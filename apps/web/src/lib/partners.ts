import catalog from '../../../desktop/src-tauri/resources/partner-packs/catalog.json';
import { t } from '../i18n';

export const packIds = ['poteto', 'matt', 'garry', 'jesse', 'pawel', 'baoyu'] as const;
export type PackId = typeof packIds[number];
export const portraitStyles = ['clay', 'anime', 'gouache', 'pixel'] as const;
export type PortraitStyle = typeof portraitStyles[number];
const extraPortraits = ['echo', 'willow', 'amber', 'sky', 'pearl', 'spark', 'iris', 'ruby', 'cat', 'corgi', 'panda', 'robot'] as const;
export const portraitIds = [...packIds, ...extraPortraits] as const;

export function portraitName(id: typeof portraitIds[number]): string {
  return t(`partner.${id}.name`);
}

export interface Partner {
  id: string;
  name: string;
  avatar: string;
  soul: string;
  skills: string[];
}

export interface PartnerPreset extends Partner {
  id: PackId;
  author: string;
  source: string;
  summary: string;
  description: string;
  example: string;
}

const authors: Record<PackId, string> = {
  poteto: 'Lauren Tan · pstack',
  matt: 'Matt Pocock · Skills',
  garry: 'Garry Tan · gstack',
  jesse: 'Jesse Vincent · Superpowers',
  pawel: 'Pawel Huryn · PM Skills',
  baoyu: 'Jim Liu · baoyu-skills',
};

// Checked against the pinned desktop bundle by partner-profiles.test.ts.
const potetoSkills = [
  'architect', 'arena', 'automate-me', 'benchmark-checklist',
  'blast-radius', 'bro', 'correct', 'create-formal-verification-skill',
  'create-verification-skill', 'figure-it-out', 'how', 'in-your-own-words',
  'interrogate', 'ketchup', 'ketchup-video', 'maintain-formal-verification-skill',
  'maintain-verification-skill', 'make-bot-ui', 'no-comments', 'no-prose',
  'poteto-help', 'poteto-mode', 'principle-attack-the-premise', 'principle-boundary-discipline',
  'principle-build-the-lever', 'principle-encode-lessons-in-structure', 'principle-exhaust-the-design-space', 'principle-experience-first',
  'principle-explain-the-number', 'principle-fix-root-causes', 'principle-foundational-thinking', 'principle-guard-the-context-window',
  'principle-laziness-protocol', 'principle-make-operations-idempotent', 'principle-migrate-callers-then-delete-legacy-apis', 'principle-minimize-reader-load',
  'principle-model-the-domain', 'principle-never-block-on-the-human', 'principle-outcome-oriented-execution', 'principle-prove-it-works',
  'principle-redesign-from-first-principles', 'principle-separate-before-serializing-shared-state', 'principle-sequence-verifiable-units', 'principle-subtract-before-you-add',
  'principle-test-behavior-not-implementation', 'principle-type-system-discipline', 'recall', 'reflect',
  'reframe', 'setup-pstack', 'sharpen', 'show-me-your-work',
  'statechart', 'swarm', 'tdd', 'teach',
  'technical-writing', 'typescript-best-practices', 'unslop', 'why',
];

export function packSkills(id: PackId): string[] {
  return id === 'poteto' ? potetoSkills : Object.keys(catalog[id].skills);
}

export function getPartnerPresets(): PartnerPreset[] {
  return packIds.map((id) => ({
    id,
    name: portraitName(id),
    avatar: id,
    author: authors[id],
    source: id === 'poteto'
      ? 'https://github.com/cursor/plugins/tree/98e32c3e777d25ace5e11f97a2760ec77aad4a1b/pstack'
      : `https://github.com/${catalog[id].repo}/tree/${catalog[id].commit}`,
    summary: t(`partner.${id}.summary`),
    description: t(`partner.${id}.description`),
    soul: t(`partner.${id}.soul`),
    example: t(`partner.${id}.example`),
    skills: packSkills(id).map((name) => `${id}/${name}`),
  }));
}
