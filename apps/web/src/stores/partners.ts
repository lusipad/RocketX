import { useMemo } from 'react';
import { create } from 'zustand';
import { t, useLocale } from '../i18n';
import { containsAnySecret } from '../lib/botLookAround';
import { getPartnerPresets, packIds, packSkills, portraitIds, portraitStyles, type Partner, type PortraitStyle } from '../lib/partners';
import { validateMemoryNoSecrets } from './butlerMemory';

interface Shelf {
  style: PortraitStyle;
  selected: string | null;
  custom: Partner[];
  preferences: Record<string, string>;
  revision: string;
}

export type PartnerDraft = Omit<Partner, 'id'> & { id?: string };

interface PartnerStore {
  shelves: Record<string, Shelf>;
  setStyle: (scope: string, style: PortraitStyle) => void;
  select: (scope: string, id: string | null) => void;
  setChatPreference: (scope: string, id: string, value: string) => void;
  clearChatPreferences: (scope: string) => number;
  save: (scope: string, draft: PartnerDraft) => Partner;
  remove: (scope: string, id: string) => void;
}

const prefix = 'rcx-partners:v1:';
export const CHAT_PREFERENCE_LIMIT = 480;

function validPreference(value: unknown): value is string {
  return typeof value === 'string' && value.length <= CHAT_PREFERENCE_LIMIT
    && !/<\/?\s*rocketx_/iu.test(value) && !containsAnySecret(value) && validateMemoryNoSecrets(value).ok;
}

const knownSkills = new Set(packIds.flatMap(id => packSkills(id).map(name => id + '/' + name)));
const isPortrait = (value: string) => portraitIds.some(id => id === value)
  || /^(?:\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]?)(?:\u200D\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]?)*$/u.test(value);

function valid(p: Partner): boolean {
  return /^custom-[a-f0-9-]{36}$/u.test(p.id)
    && typeof p.name === 'string' && p.name.trim().length > 0 && p.name.length <= 32
    && typeof p.avatar === 'string' && p.avatar.length <= 24 && isPortrait(p.avatar)
    && typeof p.soul === 'string' && p.soul.trim().length > 0 && p.soul.length <= 2400
    && !/[<>\r\n]/u.test(p.name) && !/<\/?\s*rocketx_/iu.test(p.soul)
    && !containsAnySecret(p.name + ' ' + p.soul)
    && Array.isArray(p.skills) && p.skills.every(key => knownSkills.has(key));
}

export function readPartnerShelf(scope: string): Shelf {
  const cached = usePartners.getState().shelves[prefix + scope];
  if (cached) return cached;
  try {
    const data = JSON.parse(localStorage.getItem(prefix + scope) ?? 'null');
    if (Array.isArray(data?.custom) && typeof data.revision === 'string') {
      const custom: Partner[] = data.custom.filter((p: Partner) => p && valid(p));
      const preferences: Record<string, string> = {};
      const ids = [...packIds, ...custom.map(p => p.id)];
      for (const id of ids) {
        const value = data.preferences?.[id];
        if (value && validPreference(value)) preferences[id] = value;
      }
      return {
        style: portraitStyles.includes(data.style) ? data.style : 'clay',
        selected: ids.includes(data.selected) ? data.selected : null,
        revision: data.revision,
        custom, preferences,
      };
    }
  } catch { /* Use the existing assistant when local data is unavailable. */ }
  return { selected: null, custom: [], preferences: {}, revision: '', style: 'clay' };
}

export function getActivePartner(scope: string): Partner | null {
  const { selected, custom } = readPartnerShelf(scope);
  return selected ? custom.find(p => p.id === selected)
    ?? getPartnerPresets().find(p => p.id === selected) ?? null : null;
}

export function usePartnerShelf(scope: string) {
  const shelf = usePartners(state => state.shelves[prefix + scope]);
  return useMemo(() => shelf ?? readPartnerShelf(scope), [scope, shelf]);
}

export function useActivePartner(scope: string) {
  const shelf = usePartnerShelf(scope);
  const locale = useLocale();
  return useMemo(() => {
    const partner = getActivePartner(scope);
    return partner && { ...partner, style: shelf.style };
  }, [scope, shelf, locale]);
}

// A partner changes only the chief's style and method selection. No Bot is created
// and the existing Bot Home, permissions, conversation and account memory stay intact.
export const usePartners = create<PartnerStore>((set) => {
  function persist(scope: string, shelf: Shelf) {
    const key = prefix + scope;
    try { localStorage.setItem(key, JSON.stringify(shelf)); }
    catch { throw new Error(t('partner.storage')); }
    set(state => ({ shelves: { ...state.shelves, [key]: shelf } }));
  }

  return {
    shelves: {},
    setStyle(scope, style) {
      const shelf = readPartnerShelf(scope);
      if (portraitStyles.includes(style) && style !== shelf.style) persist(scope, { ...shelf, style });
    },
    select(scope, id) {
      const shelf = readPartnerShelf(scope);
      if (id !== null && ![...getPartnerPresets(), ...shelf.custom].some(p => p.id === id)) {
        throw new Error(t('partner.invalid'));
      }
      if (id !== shelf.selected) persist(scope, { ...shelf, selected: id, revision: crypto.randomUUID() });
    },
    setChatPreference(scope, id, value) {
      const shelf = readPartnerShelf(scope);
      const note = value.trim();
      if (!validPreference(note) || !(packIds.some(key => key === id) || shelf.custom.some(p => p.id === id))) {
        throw new Error(t('partner.preferenceInvalid', { limit: CHAT_PREFERENCE_LIMIT }));
      }
      if ((shelf.preferences[id] ?? '') === note) return;
      const preferences = { ...shelf.preferences };
      if (note) preferences[id] = note;
      else delete preferences[id];
      persist(scope, { ...shelf, preferences, revision: shelf.selected === id ? crypto.randomUUID() : shelf.revision });
    },
    clearChatPreferences(scope) {
      const shelf = readPartnerShelf(scope);
      const count = Object.keys(shelf.preferences).length;
      if (count) persist(scope, { ...shelf, preferences: {}, revision: crypto.randomUUID() });
      return count;
    },
    save(scope, draft) {
      const shelf = readPartnerShelf(scope);
      const { custom } = shelf;
      const partner = {
        id: draft.id ?? 'custom-' + crypto.randomUUID(),
        name: draft.name.trim(),
        avatar: draft.avatar.trim(),
        soul: draft.soul.trim(),
        skills: [...new Set(draft.skills)],
      };
      if (!valid(partner) || (draft.id && !custom.some(p => p.id === partner.id))) {
        throw new Error(t('partner.invalid'));
      }
      const others = custom.filter(p => p.id !== partner.id);
      if ([...getPartnerPresets(), ...others].some(p => p.name.toLowerCase() === partner.name.toLowerCase())) {
        throw new Error(t('partner.duplicate'));
      }
      persist(scope, { ...shelf, selected: partner.id, custom: [partner, ...others], revision: crypto.randomUUID() });
      return partner;
    },
    remove(scope, id) {
      const shelf = readPartnerShelf(scope);
      const { selected, custom, style, revision } = shelf;
      if (!custom.some(p => p.id === id)) return;
      const preferences = { ...shelf.preferences };
      delete preferences[id];
      persist(scope, {
        style, preferences, selected: selected === id ? null : selected, custom: custom.filter(p => p.id !== id),
        revision: selected === id ? crypto.randomUUID() : revision,
      });
    },
  };
});
