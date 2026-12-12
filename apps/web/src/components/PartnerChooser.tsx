import { Check, ChevronDown, Copy, ExternalLink, MessageCircle, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { BUILTIN_BUTLER_BOT_ID } from '../lib/botProfiles';
import { getPartnerPresets, portraitIds, portraitName, portraitStyles, type Partner, type PartnerPreset, type PortraitStyle } from '../lib/partners';
import { useBotProfiles } from '../stores/botProfiles';
import { useButlerMemory } from '../stores/butlerMemory';
import { CHAT_PREFERENCE_LIMIT, usePartnerShelf, usePartners, type PartnerDraft } from '../stores/partners';
import { useChiefIdentity } from './useChiefIdentity';
import PartnerAvatar from './PartnerAvatar';

const secondary = 'inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-line bg-surface-4 px-3 text-sm font-medium text-ink hover:bg-fill-hover';
const primary = 'inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-medium text-white hover:bg-primary-hover disabled:opacity-60';
const input = 'mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm font-normal text-ink focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/15';
const label = 'text-xs font-semibold text-ink-2';

function SkillGroups({ presets, selected, onChange }: {
  presets: PartnerPreset[];
  selected: string[];
  onChange?: (skills: string[]) => void;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  const active = new Set(selected);
  const filter = query.trim().toLowerCase();
  const groups = presets.map(p => ({
    ...p,
    visible: p.skills.filter(key => (onChange || active.has(key)) && key.toLowerCase().includes(filter)),
  })).filter(p => p.visible.length);

  return (
    <div>
      <input type="search" className={input} placeholder={t('partner.search')} aria-label={t('partner.search')}
        value={query} onChange={e => setQuery(e.target.value)} />
      {!groups.length && <p className="py-3 text-xs text-ink-3">{t('partner.empty')}</p>}
      {groups.map(p => {
        const count = p.skills.filter(key => active.has(key)).length;
        const all = p.visible.every(key => active.has(key));
        return (
          <details key={p.id + Boolean(filter)} open={Boolean(filter) || undefined} className="mt-2 rounded-xl border border-line-soft bg-surface-2">
            <summary className="cursor-pointer px-3 py-2.5 text-xs font-medium text-ink">
              {p.author} <span className="ml-2 text-ink-3">{count} / {p.skills.length}</span>
            </summary>
            <div className="flex flex-wrap gap-1.5 px-3 pb-3">
              {onChange && (
                <button type="button" onClick={() => onChange(all ? selected.filter(k => !p.visible.includes(k)) : [...new Set([...selected, ...p.visible])])}
                  className="rounded-md px-2 py-1 text-xs text-primary hover:bg-primary-light">
                  {all ? t('partner.clear') : t('partner.selectAll')}
                </button>
              )}
              {p.visible.map(key => (
                <label key={key} className={`inline-flex max-w-full items-center gap-1.5 break-all rounded-md border border-line-soft bg-surface px-2 py-1 font-mono text-xs text-ink-2 ${onChange ? 'cursor-pointer hover:border-primary/50' : ''}`}>
                  {onChange && <input type="checkbox" className="shrink-0 accent-primary" checked={active.has(key)}
                    onChange={() => onChange(active.has(key) ? selected.filter(k => k !== key) : [...selected, key])} />}
                  {key.split('/')[1]}
                </label>
              ))}
            </div>
          </details>
        );
      })}
    </div>
  );
}

function PortraitPicker({ avatar, style, choose }: {
  avatar: string;
  style: PortraitStyle;
  choose: (value: PortraitStyle) => void;
}) {
  const t = useT();
  const face = portraitIds.find(id => id === avatar) ?? 'poteto';
  return (
    <div role="group" aria-label={t('partner.style')} className="grid grid-cols-4 gap-1.5">
      {portraitStyles.map(value => (
        <button type="button" key={value} data-testid={`partner-style-${value}`} aria-pressed={style === value}
          className="flex flex-col items-center justify-center gap-1 rounded-xl border border-line-soft bg-surface-2 px-1 py-2 text-xs font-medium text-ink-2 hover:border-line-strong aria-pressed:border-primary/60 aria-pressed:bg-primary-light aria-pressed:text-primary sm:flex-row sm:gap-2"
          onClick={() => choose(value)}>
          <PartnerAvatar avatar={face} variant={value} size={29} />
          {t(`partner.style.${value}`)}
        </button>
      ))}
    </div>
  );
}

function PartnerEditor({ draft, presets, change, style, chooseStyle }: {
  draft: PartnerDraft;
  presets: PartnerPreset[];
  change: (patch: Partial<PartnerDraft>) => void;
  style: PortraitStyle;
  chooseStyle: (value: PortraitStyle) => void;
}) {
  const t = useT();
  const presetAvatar = portraitIds.some(id => id === draft.avatar);
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <div className="flex items-center gap-4">
        <PartnerAvatar avatar={draft.avatar || 'poteto'} size={64} variant={style} />
        <label className={`flex-1 ${label}`}>{t('partner.name')}
          <input className={input} maxLength={32} placeholder={t('partner.namePlaceholder')} value={draft.name}
            onChange={e => change({ name: e.target.value })} />
        </label>
      </div>
      <fieldset>
        <legend className={label}>{t('partner.avatar')}</legend>
        <div className="mt-2 grid grid-cols-6 justify-items-center gap-1.5 sm:grid-cols-9 sm:gap-y-3">
          {portraitIds.map(id => (
            <button key={id} type="button" data-testid="partner-portrait" title={portraitName(id)}
              className="flex aspect-square items-center justify-center rounded-full p-0.5 hover:ring-2 hover:ring-line-strong aria-pressed:ring-2 aria-pressed:ring-primary"
              aria-label={t('partner.selectAvatar', { name: portraitName(id) })} aria-pressed={id === draft.avatar}
              onClick={() => change({ avatar: id })}>
              <PartnerAvatar avatar={id} size={40} variant={style} />
            </button>
          ))}
        </div>
        <label className="mt-3 flex items-center gap-2 text-xs text-ink-2">
          {t('partner.customAvatar')}
          <input type="text" maxLength={24} placeholder="🌱" className="h-8 w-14 rounded-lg border border-line bg-surface text-center text-base"
            value={presetAvatar ? '' : draft.avatar} onChange={e => change({ avatar: e.target.value })} />
        </label>
        {presetAvatar && <div className="mt-3"><PortraitPicker avatar={draft.avatar} style={style} choose={chooseStyle} /></div>}
      </fieldset>
      <label className={`block ${label}`}>{t('partner.soul')}
        <textarea className={`${input} min-h-28 resize-y leading-relaxed`} rows={4} maxLength={2400}
          placeholder={t('partner.soulPlaceholder')} value={draft.soul} onChange={e => change({ soul: e.target.value })} />
      </label>
      <div>
        <h3 className={label}>{t('partner.count', { count: draft.skills.length })}</h3>
        <p className="mt-1 text-xs leading-relaxed text-ink-3">{t('partner.skillHint')}</p>
        <SkillGroups presets={presets} selected={draft.skills} onChange={skills => change({ skills })} />
      </div>
    </div>
  );
}

function PartnerDialog({ scope, onClose }: { scope: string; onClose: () => void }) {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const { custom, selected, style, preferences } = usePartnerShelf(scope);
  const paused = useButlerMemory(state => state.memoryPaused && state.accountScope === scope);
  const presets = getPartnerPresets();
  const [choice, setChoice] = useState(selected);
  const [draft, setDraft] = useState<PartnerDraft | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<'delete' | 'discard' | null>(null);
  const [dirty, setDirty] = useState(false);
  const current = [...custom, ...presets].find(p => p.id === choice) ?? presets[0];
  const preset = presets.find(p => p.id === current.id);
  const savedNote = preferences[current.id] ?? '';
  const store = usePartners.getState();
  const chooseStyle = (value: PortraitStyle) => commit(() => store.setStyle(scope, value), false);

  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  function edit(value: PartnerDraft | null) {
    setDraft(value);
    setNote(null);
    setError('');
    setDirty(false);
    setConfirm(null);
  }

  function cancel() {
    if (confirm) setConfirm(null);
    else if ((draft && dirty) || (note !== null && note !== savedNote)) setConfirm('discard');
    else if (draft || note !== null) edit(null);
    else onClose();
  }

  function commit(action: () => void, close = true) {
    try {
      action();
      if (close) {
        const bots = useBotProfiles.getState();
        if (bots.accountScope === scope) bots.selectBot(BUILTIN_BUTLER_BOT_ID);
        onClose();
      }
    } catch (e) { setError(e instanceof Error ? e.message : t('partner.invalid')); }
  }

  function option(p: Partner) {
    return (
      <button key={p.id} type="button" data-testid="partner-option" aria-pressed={current.id === p.id}
        onClick={() => { setChoice(p.id); setConfirm(null); setError(''); }}
        className="flex min-w-0 shrink-0 items-center gap-2.5 rounded-xl border border-transparent p-2 text-left transition hover:bg-fill-hover aria-pressed:border-primary/25 aria-pressed:bg-primary-light sm:w-full">
        <PartnerAvatar avatar={p.avatar} size={42} variant={style} />
        <span className="min-w-0">
          <span className="flex items-center gap-1.5 text-sm font-medium text-ink">
            <span className="max-w-28 truncate">{p.name}</span>
            {selected === p.id && <Check size={14} className="shrink-0 text-primary" aria-label={t('partner.active')} />}
          </span>
          <span className="hidden truncate text-xs text-ink-3 sm:block">{presets.find(x => x.id === p.id)?.summary ?? t('partner.custom')}</span>
        </span>
      </button>
    );
  }

  return (
    <dialog ref={ref} aria-modal="true" aria-label={t('partner.title')} onCancel={e => { e.preventDefault(); cancel(); }}
      className={`fixed inset-0 m-auto h-[94dvh] max-w-none overflow-hidden rounded-2xl border border-line bg-surface-4 text-ink shadow-2xl backdrop:bg-black/35 ${note !== null ? 'max-h-[520px] w-[min(640px,96vw)]' : 'w-[min(840px,96vw)] sm:max-h-[690px]'}`}>
      <div className="flex h-full flex-col">
        <header className="flex items-start justify-between gap-3 border-b border-line-soft px-5 py-4 sm:px-6">
          <div>
            <h2 className="text-base font-semibold">{note !== null ? t('partner.preferences') : draft ? t(draft.id ? 'partner.edit' : 'partner.create') : t('partner.title')}</h2>
            {note === null && <p className="mt-1 text-xs leading-relaxed text-ink-3">{t('partner.subtitle')}</p>}
          </div>
          <button type="button" className="rounded-lg p-1.5 text-ink-3 hover:bg-fill-hover" aria-label={t('partner.close')} onClick={cancel}><X size={17} /></button>
        </header>
        {note !== null ? (
          <div className="min-h-0 flex-1 overflow-auto p-5 sm:p-8">
            <div className="mx-auto max-w-xl">
              <div className="mb-6 flex items-center gap-4">
                <PartnerAvatar avatar={current.avatar} size={64} variant={style} />
                <div className="min-w-0">
                  <h3 className="break-words text-lg font-semibold">{t('partner.preferencesFor', { name: current.name })}</h3>
                  <p className="mt-1 break-words text-sm leading-relaxed text-ink-2">{t('partner.preferenceHelp', { name: current.name })}</p>
                </div>
              </div>
              <textarea className={`${input} min-h-36 resize-y leading-relaxed`} rows={7} maxLength={CHAT_PREFERENCE_LIMIT}
                aria-label={t('partner.preferences')} placeholder={t('partner.preferencePlaceholder')}
                value={note} onChange={e => { setNote(e.target.value); setError(''); }} />
              <div className="mt-1 flex items-center justify-between text-xs text-ink-3">
                <button type="button" disabled={!note} className="py-2 hover:text-danger disabled:opacity-50"
                  onClick={() => { setNote(''); setError(''); }}>{t('partner.preferenceClear')}</button>
                <span>{note.length} / {CHAT_PREFERENCE_LIMIT}</span>
              </div>
              {paused && <p className="mt-3 text-sm text-warning">{t('partner.preferencePaused')}</p>}
            </div>
          </div>
        ) : draft ? (
          <div className="min-h-0 flex-1 overflow-auto px-5 py-5">
            <PartnerEditor draft={draft} presets={presets} style={style} chooseStyle={chooseStyle}
              change={patch => { setDirty(true); setError(''); setDraft({ ...draft, ...patch }); }} />
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            <div className="flex shrink-0 flex-col border-b border-line-soft bg-surface-2 sm:w-[272px] sm:border-b-0 sm:border-r">
              <div className="flex min-h-0 flex-1 gap-1 overflow-auto p-2 sm:flex-col sm:p-3">
                {custom.length > 0 && <h3 className="hidden px-2 py-1 text-xs font-medium text-ink-3 sm:block">{t('partner.mine')}</h3>}
                {custom.map(option)}
                <h3 className="hidden px-2 py-1 text-xs font-medium text-ink-3 sm:block">{t('partner.builtin')}</h3>
                {presets.map(option)}
              </div>
              <button className={`${secondary} mx-3 mb-3 mt-1 shrink-0`} type="button" onClick={() => edit({ name: '', avatar: 'poteto', soul: '', skills: [] })}>
                <Plus size={15} />{t('partner.create')}
              </button>
            </div>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <div key={current.id} className="min-h-0 flex-1 overflow-auto p-5 sm:p-6">
                <div className="flex items-center gap-4">
                  <PartnerAvatar avatar={current.avatar} size={76} variant={style} />
                  <div className="min-w-0 flex-1">
                    <h3 className="break-words text-xl font-semibold">{current.name}</h3>
                    {preset ? (
                      <a href={preset.source} className="inline-flex items-center gap-1 text-xs text-primary hover:underline" title={t('partner.details')} target="_blank" rel="noopener noreferrer">
                        {preset.author}<ExternalLink size={11} />
                      </a>
                    ) : <span className="text-xs text-ink-3">{t('partner.custom')}</span>}
                  </div>
                  <button type="button" className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-line px-2 py-2 text-xs font-medium text-ink-2 hover:bg-fill-hover"
                    onClick={() => { setNote(savedNote); setConfirm(null); setError(''); }}>
                    <MessageCircle size={14} className={savedNote ? 'text-primary' : ''} />{t('partner.preferences')}
                    {savedNote && <Check size={13} className="text-primary" />}
                  </button>
                </div>
                <div className="mt-4"><PortraitPicker avatar={current.avatar} style={style} choose={chooseStyle} /></div>
                <h4 className={`mb-2 mt-5 ${label}`}>{t(preset ? 'partner.intro' : 'partner.soul')}</h4>
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-ink-2">{preset?.description ?? current.soul}</p>
                {preset && (
                  <div className="mt-4 rounded-xl border border-line-soft bg-surface-2 p-4">
                    <div className="mb-2 text-xs font-medium text-ink-3">{t('partner.sample')}</div>
                    <p className="text-xs text-ink-2">{t('partner.question')}</p>
                    <p className="mt-2 border-l-2 border-primary/50 pl-3 text-sm leading-relaxed">{preset.example}</p>
                  </div>
                )}
                {current.skills.length ? (
                  <details className="mt-4">
                    <summary className="cursor-pointer text-sm font-medium text-ink">{t('partner.count', { count: current.skills.length })}</summary>
                    <p className="mt-2 text-xs leading-relaxed text-ink-3">{t('partner.dependency')}</p>
                    <SkillGroups presets={presets} selected={current.skills} />
                  </details>
                ) : <p className="mt-5 text-xs text-ink-3">{t('partner.noSkills')}</p>}
              </div>
            </div>
          </div>
        )}
        {error && <p role="alert" className="px-5 py-2 text-sm text-danger">{error}</p>}
        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line-soft p-3 sm:px-6">
          {confirm ? (
            <>
              <span className="mr-auto break-words text-sm">{confirm === 'delete' ? t('partner.deletePrompt', { name: current.name }) : t('partner.discard')}</span>
              <button className={secondary} type="button" onClick={() => setConfirm(null)}>{t('partner.cancel')}</button>
              <button className={`${secondary} text-danger`} type="button" onClick={() => confirm === 'delete'
                ? commit(() => { store.remove(scope, current.id); setChoice(null); setConfirm(null); }, false) : edit(null)}>
                {t(confirm === 'delete' ? 'partner.deleteYes' : 'partner.discardYes')}
              </button>
            </>
          ) : note !== null ? (
            <>
              <button type="button" className={secondary} onClick={cancel}>{t('partner.cancel')}</button>
              <button type="button" className={primary} disabled={note.trim() === savedNote}
                onClick={() => commit(() => { store.setChatPreference(scope, current.id, note); edit(null); }, false)}>
                {t('partner.preferenceSave')}
              </button>
            </>
          ) : draft ? (
            <>
              <button type="button" className={secondary} onClick={cancel}>{t('partner.cancel')}</button>
              <button type="button" className={primary} onClick={() => commit(() => store.save(scope, draft))}>{t('partner.save')}</button>
            </>
          ) : (
            <>
              {selected && <button type="button" className="mr-auto px-1 py-2 text-xs text-ink-2 hover:text-primary" onClick={() => commit(() => store.select(scope, null))}>{t('partner.reset')}</button>}
              {!preset && (
                <>
                  <button type="button" aria-label={t('partner.remove')} className="rounded-lg p-2 text-danger hover:bg-fill-hover" onClick={() => setConfirm('delete')}><Trash2 size={15} /></button>
                  <button type="button" className={secondary} onClick={() => edit(current)}><Pencil size={14} />{t('partner.edit')}</button>
                </>
              )}
              <button type="button" className={secondary} onClick={() => edit({ name: t('partner.copyName', { name: current.name }).slice(0, 32), avatar: current.avatar, soul: current.soul, skills: [...current.skills] })}>
                <Copy size={14} />{t('partner.copy')}
              </button>
              <button type="button" className={primary} disabled={selected === current.id} onClick={() => commit(() => store.select(scope, current.id))}>
                {t(selected === current.id ? 'partner.active' : 'partner.activate')}
              </button>
            </>
          )}
        </footer>
      </div>
    </dialog>
  );
}

export default function PartnerChooser({ scope }: { scope: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const chief = useChiefIdentity(scope);
  const { selected } = usePartnerShelf(scope);
  return (
    <>
      <button type="button" aria-haspopup="dialog" data-testid="partner-chooser" title={t('partner.choose')} aria-label={selected ? t('partner.choose') + ' · ' + chief.name : t('partner.choose')}
        onClick={() => setOpen(true)} className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface-4 px-2 text-xs font-medium hover:border-primary/50">
        <PartnerAvatar {...chief} size={22} />
        <span className="max-w-[80px] truncate @max-[298px]/brief:sr-only">{selected ? chief.name : t('partner.choose')}</span>
        <ChevronDown size={12} className="@max-[298px]/brief:hidden" />
      </button>
      {open && <PartnerDialog key={scope} scope={scope} onClose={() => setOpen(false)} />}
    </>
  );
}
