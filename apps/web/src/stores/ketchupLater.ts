import { create } from 'zustand';
import { canDeferKetchupItem, ketchupDeferralKey, type DecisionItem } from '../lib/ketchupFeed';

const HOUR = 60 * 60_000;

// Deferring a card only changes its position in this session. It never affects execution or delivery.
interface KetchupLater {
  byScope: Map<string, ReadonlyMap<string, number>>;
  defer: (scope: string, item: DecisionItem) => void;
  restore: (scope: string, key: string) => void;
}

export const useKetchupLater = create<KetchupLater>((set, get) => ({
  byScope: new Map(),
  defer: (scope, item) => {
    if (!canDeferKetchupItem(item)) return;
    const key = ketchupDeferralKey(item);
    const until = Date.now() + HOUR;
    const byScope = new Map(get().byScope);
    byScope.set(scope, new Map(byScope.get(scope)).set(key, until));
    set({ byScope });
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        if (get().byScope.get(scope)?.get(key) === until) get().restore(scope, key);
      }, HOUR);
    }
  },
  restore: (scope, key) => {
    const byScope = new Map(get().byScope);
    const next = new Map(byScope.get(scope));
    next.delete(key);
    if (next.size) byScope.set(scope, next);
    else byScope.delete(scope);
    set({ byScope });
  },
}));
