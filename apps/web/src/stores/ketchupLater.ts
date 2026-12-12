import { create } from 'zustand';
import { canDeferKetchupItem, ketchupDeferralKey, type DecisionItem } from '../lib/ketchupFeed';

const HOUR = 60 * 60_000;
const STORAGE_KEY = 'rcx-ketchup-later:v1';
type Deferral = [scope: string, key: string, until: number];

// Deferring changes visibility only. Never persist a task, its prompt, or its execution state.
interface KetchupLater {
  byScope: Map<string, ReadonlyMap<string, number>>;
  defer: (scope: string, item: DecisionItem) => void;
  restore: (scope: string, key: string) => void;
}

function readDeferrals(fallback: Deferral[]): Deferral[] {
  try {
    const rows = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    if (!Array.isArray(rows)) return [];
    return rows.filter(row => Array.isArray(row) && row.length === 3 &&
      typeof row[0] === 'string' && typeof row[1] === 'string' && Number.isSafeInteger(row[2]));
  } catch {
    return fallback;
  }
}

export const useKetchupLater = create<KetchupLater>(set => {
  let active: Deferral[] = [];
  let unsaved = false;
  let timer: number | undefined;
  // A second window can write before its storage notification arrives.
  const current = () => unsaved ? active : readDeferrals(active);

  function refresh(rows: Deferral[], save = false) {
    const now = Date.now();
    active = rows.filter(([, , until]) => until > now && until <= now + HOUR);
    const byScope = new Map<string, Map<string, number>>();
    let next = Infinity;
    for (const [scope, key, until] of active) {
      const bucket = byScope.get(scope) ?? new Map<string, number>();
      byScope.set(scope, bucket.set(key, until));
      next = Math.min(next, until);
    }
    if (save || rows.length !== active.length) {
      try {
        if (active.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(active));
        else localStorage.removeItem(STORAGE_KEY);
        unsaved = false;
      } catch { unsaved = true; }
    }
    if (typeof window !== 'undefined') {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = next === Infinity ? undefined : window.setTimeout(() => set({ byScope: refresh(current(), true) }), next - now);
    }
    return byScope;
  }

  function update(scope: string, key: string, until?: number) {
    const rows = current().filter(([s, k]) => s !== scope || k !== key);
    if (until !== undefined) rows.push([scope, key, until]);
    set({ byScope: refresh(rows, true) });
  }

  if (typeof window !== 'undefined') {
    window.addEventListener?.('storage', event => {
      if (event.key === STORAGE_KEY || event.key === null) set({ byScope: refresh(current()) });
    });
  }
  return {
    byScope: refresh(current()),
    defer: (scope, item) => {
      if (canDeferKetchupItem(item)) update(scope, ketchupDeferralKey(item), Date.now() + HOUR);
    },
    restore: (scope, key) => update(scope, key),
  };
});
