import { useMemo } from 'react';
import { create } from 'zustand';
import { t, useLocale } from '../i18n';
import { containsAnySecret } from '../lib/botLookAround';
import { getPartnerPresets, packIds, packSkills, portraitIds, portraitStyles, type Partner, type PortraitStyle } from '../lib/partners';

interface Shelf {
  style: PortraitStyle;
  selected: string | null;
  custom: Partner[];
  revision: string;
}

export type PartnerDraft = Omit<Partner, 'id'> & { id?: string };

interface PartnerStore {
  shelves: Record<string, Shelf>;
  setStyle: (scope: string, style: PortraitStyle) => void;
  select: (scope: string, id: string | null) => void;
  save: (scope: string, draft: PartnerDraft) => Partner;
  remove: (scope: string, id: string) => void;
}

const prefix = 'rcx-partners:v1:';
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
      return {
        style: portraitStyles.includes(data.style) ? data.style : 'clay',
        selected: typeof data.selected === 'string' ? data.selected : null,
        revision: data.revision,
        custom: data.custom.filter((p: Partner) => p && valid(p)),
      };
    }
  } catch { /* Use the existing assistant when local data is unavailable. */ }
  return { selected: null, custom: [], revision: '', style: 'clay' };
}

export function getActivePartner(scope: string): Partner | null {
  const { selected, custom } = readPartnerShelf(scope);
  return selected ? custom.find(p => p.id === selected)
    ?? getPartnerPresets().find(p => p.id === selected) ?? null : null;
}

export function useActivePartner(scope: string) {
  const shelf = usePartners(state => state.shelves[prefix + scope]);
  const locale = useLocale();
  return useMemo(() => {
    const partner = getActivePartner(scope);
    return partner && { ...partner, style: readPartnerShelf(scope).style };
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
    save(scope, draft) {
      const { custom, style } = readPartnerShelf(scope);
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
      persist(scope, { style, selected: partner.id, custom: [partner, ...others], revision: crypto.randomUUID() });
      return partner;
    },
    remove(scope, id) {
      const { selected, custom, style, revision } = readPartnerShelf(scope);
      if (!custom.some(p => p.id === id)) return;
      persist(scope, {
        style, selected: selected === id ? null : selected, custom: custom.filter(p => p.id !== id),
        revision: selected === id ? crypto.randomUUID() : revision,
      });
    },
  };
});
