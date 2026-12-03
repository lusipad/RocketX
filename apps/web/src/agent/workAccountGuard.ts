import { t } from '../i18n';
import { captureButlerAccountGeneration } from '../platform/butlerAccountReady';
import { resolveButlerAccountScope } from '../stores/butlerMemory';

export interface WorkAccountGuard {
  readonly scope: string;
  isCurrent: () => boolean;
  assertCurrent: () => void;
}

function readLocalOwnerScope(): string | null {
  try {
    return globalThis.localStorage?.getItem('rcx-owner')?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Captures the initiating account scope and runtime account generation at the start
 * of an async work operation so late replies, model outputs, storage writes, or
 * dispatches can never mutate or leak into a different account after a switch.
 */
export function createWorkAccountGuard(expectedScope?: string): WorkAccountGuard {
  const liveScope = resolveButlerAccountScope();
  const scope = expectedScope?.trim() || liveScope;
  const assertGeneration = captureButlerAccountGeneration();
  const initialOwner = readLocalOwnerScope();
  const scopeMatchesAtStart = scope === liveScope && (!initialOwner || initialOwner === scope);

  const isCurrent = (): boolean => {
    if (!scopeMatchesAtStart) return false;
    try {
      assertGeneration();
    } catch {
      return false;
    }
    if (resolveButlerAccountScope() !== scope) return false;
    const owner = readLocalOwnerScope();
    if (owner && owner !== scope) return false;
    return true;
  };

  const assertCurrent = (): void => {
    if (!isCurrent()) {
      throw new Error(t('nav.butlerAccount.switchedCanceled'));
    }
  };

  return { scope, isCurrent, assertCurrent };
}
