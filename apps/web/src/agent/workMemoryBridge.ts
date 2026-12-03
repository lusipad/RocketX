import { t } from '../i18n';
import { MUTED_TRIAGE_SCOPE_TAG } from '../lib/workIntelligence';
import type { ButlerMemoryEntry, NativeWorkCard } from '../platform/desktopCommands';
import {
  isMemoryCurrent,
  resolveButlerAccountScope,
  useButlerMemory,
  validateMemoryNoSecrets,
} from '../stores/butlerMemory';
import { useWorkLedger } from '../stores/workLedger';
import { useWorkPanelView } from '../stores/workPanelView';
import { createWorkAccountGuard } from './workAccountGuard';

export function readActiveLongTermMemories(
  accountScope = resolveButlerAccountScope(),
): ButlerMemoryEntry[] {
  const memState = useButlerMemory.getState();
  if (memState.memoryPaused) return [];
  return memState.memories.filter((m) => m.accountScope === accountScope && isMemoryCurrent(m));
}

export interface MutedTriageScopeRule {
  memoryId: string;
  scopeKey: string;
  displayScope: string;
  title: string;
}

export function listMutedTriageScopeRules(
  accountScope = resolveButlerAccountScope(),
): MutedTriageScopeRule[] {
  const memories = readActiveLongTermMemories(accountScope);
  const out: MutedTriageScopeRule[] = [];
  for (const m of memories) {
    if (!m.tags.includes(MUTED_TRIAGE_SCOPE_TAG)) continue;
    const scopeTag = m.tags.find((tag) => tag.startsWith('scope:') && tag.length > 6);
    if (!scopeTag) continue;
    const scopeKey = scopeTag.slice(6).toLowerCase();
    const displayScope = m.title.replace(/^.*?[：:]\s*/u, '').trim() || scopeKey;
    out.push({ memoryId: m.id, scopeKey, displayScope, title: m.title });
  }
  return out;
}

export async function unmuteTriageScopeMemory(
  scopeKeyOrMemoryId: string,
  accountScope = resolveButlerAccountScope(),
): Promise<boolean> {
  const guard = createWorkAccountGuard(accountScope);
  if (!guard.isCurrent()) return false;
  const norm = scopeKeyOrMemoryId.trim().toLowerCase();
  if (!norm) return false;

  const memState = useButlerMemory.getState();
  const targets = memState.memories.filter(
    (m) =>
      m.accountScope === guard.scope &&
      isMemoryCurrent(m) &&
      m.tags.includes(MUTED_TRIAGE_SCOPE_TAG) &&
      (m.id === scopeKeyOrMemoryId || m.tags.some((t) => t.toLowerCase() === `scope:${norm}`)),
  );
  if (targets.length === 0) return false;

  for (const target of targets) {
    if (!guard.isCurrent()) return false;
    await useButlerMemory.getState().deleteMemory(target.id).catch(() => undefined);
  }
  return true;
}

/**
 * Distills repeated Triage rejections (>= 3 declined items from an unowned external project/repo)
 * into a durable `preference` entry in `useButlerMemory` so future backlog noise from that scope
 * is deterministically folded into `ignore_resolved` without spending LLM tokens.
 */
export async function distillWorkEpisodicToLongTermMemory(
  accountScope = resolveButlerAccountScope(),
): Promise<number> {
  const guard = createWorkAccountGuard(accountScope);
  if (!guard.isCurrent()) return 0;
  const memState = useButlerMemory.getState();
  if (memState.memoryPaused) return 0;
  if (memState.accountScope !== guard.scope) {
    memState.setAccountScope(guard.scope);
  }
  if (!memState.hydrated && !memState.loading) {
    await memState.hydrate({ accountScope: guard.scope }).catch(() => undefined);
  }
  if (!guard.isCurrent()) return 0;

  const episodic = useWorkPanelView.getState().episodicMemory;
  const ledger = useWorkLedger.getState();
  const openCards = ledger.cards.filter(
    (c) => !c.done && c.state.stage !== 'done' && c.state.waitState !== 'canceled',
  );
  const openCardIds = new Set(openCards.map((c) => c.id));

  const activeOwnedScopes = new Set<string>();
  for (const card of openCards) {
    if (card.state.projectKey) activeOwnedScopes.add(card.state.projectKey.trim().toLowerCase());
    if (card.adoProject) activeOwnedScopes.add(card.adoProject.trim().toLowerCase());
  }
  for (const link of ledger.links) {
    if (!openCardIds.has(link.todoId)) continue;
    if (link.project) activeOwnedScopes.add(link.project.trim().toLowerCase());
    if (link.repo) {
      const repoNorm = link.repo.trim().toLowerCase();
      activeOwnedScopes.add(repoNorm);
      const base = repoNorm.split(/[\\/]/).filter(Boolean).pop();
      if (base) activeOwnedScopes.add(base);
    }
  }
  for (const rec of episodic) {
    if ((rec.kind === 'accepted_triage' || rec.kind === 'merged_entity') && rec.projectOrRepo) {
      activeOwnedScopes.add(rec.projectOrRepo.trim().toLowerCase());
    }
  }

  const declinedByScope = new Map<string, { rawName: string; titles: string[] }>();
  for (const rec of episodic) {
    if (rec.kind !== 'declined_triage' || !rec.projectOrRepo) continue;
    const norm = rec.projectOrRepo.trim().toLowerCase();
    if (!norm || activeOwnedScopes.has(norm)) continue;
    const normBase = norm.split(/[\\/]/).filter(Boolean).pop();
    if (normBase && activeOwnedScopes.has(normBase)) continue;
    const bucket = declinedByScope.get(norm) ?? {
      rawName: rec.projectOrRepo.trim(),
      titles: [],
    };
    bucket.titles.push(rec.title);
    declinedByScope.set(norm, bucket);
  }

  let distilledCount = 0;
  for (const [normScope, { rawName, titles }] of declinedByScope.entries()) {
    if (!guard.isCurrent()) break;
    if (titles.length < 3) continue;
    const scopeTag = `scope:${normScope}`;
    const title = t('agent.workPanel.memory.mutedScopeTitle', { scope: rawName });
    const content = t('agent.workPanel.memory.mutedScopeContent', {
      scope: rawName,
      count: titles.length,
      examples: titles.slice(0, 3).join('；'),
    });
    if (!validateMemoryNoSecrets(title).ok || !validateMemoryNoSecrets(content).ok) continue;

    const latestMemState = useButlerMemory.getState();
    const existing = latestMemState.memories.find(
      (m) =>
        m.accountScope === guard.scope &&
        isMemoryCurrent(m) &&
        m.tags.includes(MUTED_TRIAGE_SCOPE_TAG) &&
        m.tags.includes(scopeTag),
    );
    if (existing) {
      if (existing.content !== content) {
        if (!guard.isCurrent()) break;
        await latestMemState.correctMemory(existing.id, { content }).catch(() => undefined);
        distilledCount += 1;
      }
    } else {
      if (!guard.isCurrent()) break;
      await latestMemState
        .upsertMemory({
          accountScope: guard.scope,
          category: 'preference',
          title,
          content,
          tags: [MUTED_TRIAGE_SCOPE_TAG, scopeTag, 'work-triage-calibrated'],
          sourceKind: 'assistant_review',
          sourceRef: `work-triage:${normScope}`,
          confidence: 0.88,
          enabled: true,
        })
        .catch(() => undefined);
      distilledCount += 1;
    }
  }

  return distilledCount;
}

/**
 * Records a 30-day rolling `episodic_summary` memory scoped to the card's workspace
 * when a significant committed work item is completed, enriching future kickoff plans.
 */
export async function recordCompletedWorkLongTermMemory(input: {
  card: NativeWorkCard;
  outcomeNote?: string | null;
  workspaceRoot?: string | null;
  accountScope?: string;
}): Promise<void> {
  const guard = createWorkAccountGuard(input.accountScope);
  if (!guard.isCurrent()) return;
  const scope = guard.scope;
  const memState = useButlerMemory.getState();
  if (memState.memoryPaused) return;
  if (memState.accountScope !== scope) {
    memState.setAccountScope(scope);
  }
  if (!memState.hydrated && !memState.loading) {
    await memState.hydrate({ accountScope: scope }).catch(() => undefined);
  }
  if (!guard.isCurrent()) return;

  const title = t('agent.workPanel.memory.completedWorkTitle', {
    title: input.card.title.slice(0, 60),
  });
  const detail = [
    input.card.state.goal && input.card.state.goal !== input.card.title
      ? input.card.state.goal
      : '',
    input.outcomeNote ?? '',
  ]
    .filter(Boolean)
    .join(' — ')
    .slice(0, 240);
  const content = detail || input.card.title;
  if (!validateMemoryNoSecrets(title).ok || !validateMemoryNoSecrets(content).ok) return;

  const latestMemState = useButlerMemory.getState();
  const existing = latestMemState.memories.find(
    (m) =>
      m.accountScope === scope &&
      isMemoryCurrent(m) &&
      m.sourceRef === `work-card:${input.card.id}`,
  );
  if (existing) return;

  const THIRTY_DAYS_MS = 30 * 24 * 3_600_000;
  await latestMemState
    .upsertMemory({
      accountScope: scope,
      category: 'episodic_summary',
      title,
      content,
      tags: [
        'work-completed',
        ...(input.card.state.projectKey ? [input.card.state.projectKey] : []),
      ],
      workspaceRoot: input.workspaceRoot?.trim() || null,
      sourceKind: 'assistant_review',
      sourceRef: `work-card:${input.card.id}`,
      confidence: 0.85,
      enabled: true,
      expiresAt: Date.now() + THIRTY_DAYS_MS,
    })
    .catch(() => undefined);
}
