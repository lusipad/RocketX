/**
 * Prompt Cache protection via delta-hashed per-turn context blocks
 * (inspired by Multica's `perTurnContextBlocks` / MUL-5377).
 *
 * Pure domain module (DP1-safe, zero store/Tauri dependencies):
 * Dynamic run-scoped metadata (branch, worktree, triggering actor, connected apps,
 * active work card stage) changes between turns. Injecting it into system/brief
 * messages[0] invalidates the entire cached conversation prefix on every resume.
 *
 * Instead, compute a canonical hash snapshot per session and append ONLY changed
 * blocks at the tail of the current user turn message.
 */

export interface TurnDynamicContextInput {
  initiatorName?: string | null;
  worktreeBranch?: string | null;
  worktreeBase?: string | null;
  workCardId?: string | null;
  workCardStage?: string | null;
  connectedApps?: readonly string[];
  continuityNotice?: string | null;
}

export interface SessionContextSnapshot {
  initiatorHash: string;
  worktreeHash: string;
  workCardHash: string;
  connectedAppsHash: string;
}

export interface PerTurnContextDeltaResult {
  /** Trailing delta block to append to the user message (empty string when unchanged). */
  deltaBlock: string;
  /** Updated snapshot to persist for the next turn of the same session. */
  nextSnapshot: SessionContextSnapshot;
  /** True when at least one dynamic section changed compared to prior snapshot. */
  changed: boolean;
}

function fnv1aHex(input: string): string {
  if (!input) return '';
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function renderInitiatorBlock(name?: string | null): string {
  const clean = name?.trim();
  return clean ? `## On Behalf Of\nTriggered by: ${clean}` : '';
}

function renderWorktreeBlock(branch?: string | null, base?: string | null): string {
  const b = branch?.trim();
  if (!b) return '';
  const baseText = base?.trim() ? ` (base: ${base.trim()})` : '';
  return `## Worktree\nActive branch: ${b}${baseText}`;
}

function renderWorkCardBlock(cardId?: string | null, stage?: string | null): string {
  const id = cardId?.trim();
  if (!id) return '';
  return `## Work Item\nCard: ${id}${stage?.trim() ? ` · Stage: ${stage.trim()}` : ''}`;
}

function renderConnectedAppsBlock(apps?: readonly string[]): string {
  const normalized = [...new Set((apps ?? []).map((a) => a.trim()).filter(Boolean))].sort();
  if (normalized.length === 0) return '';
  return `## Connected Apps\nAvailable: ${normalized.join(', ')}`;
}

export function buildPerTurnContextDelta(
  input: TurnDynamicContextInput,
  prior?: SessionContextSnapshot | null,
): PerTurnContextDeltaResult {
  const initiatorBlock = renderInitiatorBlock(input.initiatorName);
  const worktreeBlock = renderWorktreeBlock(input.worktreeBranch, input.worktreeBase);
  const workCardBlock = renderWorkCardBlock(input.workCardId, input.workCardStage);
  const appsBlock = renderConnectedAppsBlock(input.connectedApps);

  const nextSnapshot: SessionContextSnapshot = {
    initiatorHash: fnv1aHex(initiatorBlock),
    worktreeHash: fnv1aHex(worktreeBlock),
    workCardHash: fnv1aHex(workCardBlock),
    connectedAppsHash: fnv1aHex(appsBlock),
  };

  const parts: string[] = [];
  if (input.continuityNotice?.trim()) {
    parts.push(`## Session Continuity\n${input.continuityNotice.trim()}`);
  }

  const pushDiff = (
    block: string,
    nextHash: string,
    priorHash: string | undefined,
    clearText: string,
  ) => {
    if (!prior) {
      if (block) parts.push(block);
      return;
    }
    if (nextHash !== priorHash) {
      parts.push(block || clearText);
    }
  };

  pushDiff(
    initiatorBlock,
    nextSnapshot.initiatorHash,
    prior?.initiatorHash,
    '## On Behalf Of\nNo specific triggering user for this turn.',
  );
  pushDiff(
    worktreeBlock,
    nextSnapshot.worktreeHash,
    prior?.worktreeHash,
    '## Worktree\nNo isolated worktree branch is bound for this turn.',
  );
  pushDiff(
    workCardBlock,
    nextSnapshot.workCardHash,
    prior?.workCardHash,
    '## Work Item\nNo active work card is bound for this turn.',
  );
  pushDiff(
    appsBlock,
    nextSnapshot.connectedAppsHash,
    prior?.connectedAppsHash,
    '## Connected Apps\nNo external apps are attached to this turn.',
  );

  const deltaBlock = parts.length > 0
    ? `<rocketx_turn_context>\n${parts.join('\n\n')}\n</rocketx_turn_context>`
    : '';

  return {
    deltaBlock,
    nextSnapshot,
    changed: parts.length > 0,
  };
}

/**
 * Appends any changed per-turn context delta to the tail of a user message,
 * preserving the entire cached prefix before it.
 */
export function appendTurnContextDelta(userText: string, deltaBlock: string): string {
  if (!deltaBlock.trim()) return userText;
  const trimmed = userText.trimEnd();
  return trimmed ? `${trimmed}\n\n${deltaBlock}` : deltaBlock;
}
