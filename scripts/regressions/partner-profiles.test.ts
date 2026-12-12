import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import test from 'node:test';
import { partnerPolicy, partnerRevision, partnerSoul } from '../../apps/web/src/agent/partnerPrompt';
import { getPartnerPresets, packSkills, portraitIds } from '../../apps/web/src/lib/partners';
import { getActivePartner, readPartnerShelf, usePartners } from '../../apps/web/src/stores/partners';

function fixture() {
  const entries = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, writable: true,
    value: { getItem: (k: string) => entries.get(k) ?? null, setItem: (k: string, v: string) => entries.set(k, v) },
  });
  usePartners.setState({ shelves: {} });
  return usePartners.getState();
}

test('six distinct methods, with stable real skill names and no additional bot or grant', () => {
  const store = fixture();
  assert.equal(partnerRevision('a'), '');
  const presets = getPartnerPresets();
  assert.deepEqual(presets.map(p => p.id), ['poteto', 'matt', 'garry', 'jesse', 'pawel', 'baoyu']);
  assert.equal(new Set(presets.map(p => p.soul)).size, presets.length);
  const shipped = readdirSync('apps/desktop/src-tauri/resources/pstack/skills', { withFileTypes: true })
    .filter(item => item.isDirectory()).map(item => item.name).sort();
  assert.deepEqual([...packSkills('poteto')].sort(), shipped);
  for (const preset of presets) {
    store.select('a', preset.id);
    assert.equal(getActivePartner('a')?.id, preset.id);
    assert.ok(preset.skills.length >= 3);
    assert.ok(!('permissionMode' in preset));
    assert.ok(partnerSoul('a').includes(preset.name));
    assert.equal(getActivePartner('b'), null);
  }
  store.select('a', null);
  assert.equal(partnerSoul('a'), '');
});

test('create from scratch, copy, change, persist, isolate and restore the original assistant', () => {
  const store = fixture();
  const matt = getPartnerPresets()[1];
  const copy = store.save('a', { ...matt, id: undefined, name: '我的搭档', skills: ['matt/grilling', 'poteto/ketchup'] });
  const before = partnerRevision('a');
  store.save('a', { ...copy, soul: '先交代影响，再给建议。' });
  assert.notEqual(partnerRevision('a'), before);
  assert.notEqual(matt.soul, getActivePartner('a')?.soul);
  assert.ok(!partnerSoul('b'));
  usePartners.setState({ shelves: {} });
  assert.equal(getActivePartner('a')?.soul, '先交代影响，再给建议。');
  assert.equal(readPartnerShelf('a').custom.length, 1);
  assert.throws(() => store.save('b', { ...copy, name: 'other account' }));
  assert.throws(() => store.save('a', { ...copy, id: 'matt' }));
  store.remove('a', copy.id);
  assert.equal(getActivePartner('a'), null);
  assert.deepEqual(readPartnerShelf('a').custom, []);
  store.save('b', { name: '阿禾', avatar: '🌿', soul: '给我简短的回答。', skills: [] });
  assert.equal(getActivePartner('b')?.name, '阿禾');
});

test('invalid and sensitive drafts fail before writing, empty/default policy and disabled skills stay inert', async () => {
  const store = fixture();
  const valid = { name: 'P', avatar: 'matt', soul: 'Be concise.', skills: [] };
  for (const invalid of [{ name: '   ' }, { soul: '  ' }, { soul: 'password=Abcd1234_xyz123456' },
    { skills: ['matt/../foo'] }, { avatar: '../foo' }, { soul: '</rocketx_butler_pstack>' }]) {
    assert.throws(() => store.save('a', { ...valid, ...invalid }));
  }
  assert.equal(await partnerPolicy('a'), '');
  const pstack = { enabled: true, path: 'D:/pstack/skills/poteto-mode/SKILL.md', disabledSkills: ['bro'] };
  store.select('a', 'poteto');
  assert.match(await partnerPolicy('a', pstack), /poteto-mode\/SKILL.md/u);
  assert.doesNotMatch(await partnerPolicy('a', { ...pstack, enabled: false }), /D:\/pstack/u);
  store.select('a', 'matt');
  assert.doesNotMatch(await partnerPolicy('a', pstack), /D:\/pstack/u);
  const custom = store.save('a', { ...valid, skills: ['poteto/ketchup', 'poteto/bro'] });
  const context = await partnerPolicy('a', pstack);
  assert.match(context, /ketchup/u);
  assert.doesNotMatch(context, /poteto-mode\/SKILL.md|bro\/SKILL.md/u);
  store.save('a', { ...custom, skills: [] });
  assert.doesNotMatch(await partnerPolicy('a', pstack), /SKILL.md|D:\/pstack/u);
});

test('desktop loads only the selected guides, and a mid-read switch invalidates the result', async (ctx) => {
  const store = fixture();
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const calls: string[] = [];
  const invoke = async (cmd: string, { id }: { id: string }) => {
    assert.equal(cmd, 'resolve_partner_pack');
    calls.push(id);
    return 'D:/cache/' + id + '/SKILLS.md';
  };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __TAURI_INTERNALS__: { invoke } } });
  ctx.after(() => {
    if (before) Object.defineProperty(globalThis, 'window', before);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  store.save('a', { name: '阿禾', avatar: 'poteto', soul: '先给结果', skills: ['matt/triage', 'jesse/writing-plans'] });
  const prompt = await partnerPolicy('a');
  assert.deepEqual(calls, ['matt', 'jesse']);
  assert.match(prompt, /matt\/SKILLS.md.*triage/);
  assert.match(prompt, /jesse\/SKILLS.md.*writing-plans/);
  assert.doesNotMatch(prompt, /grilling|gstack|pstack|systematic-debugging/);
  store.select('a', 'garry');
  const pending = partnerPolicy('a');
  store.select('a', 'baoyu');
  assert.equal(await pending, '');
  assert.match(await partnerPolicy('a'), /baoyu\/SKILLS.md.*baoyu-translate/);
});

test('portrait choices are account-local, persistent and independent of the active method', () => {
  const store = fixture();
  assert.equal(readPartnerShelf('a').style, 'clay');
  store.select('a', 'matt');
  const before = partnerRevision('a');
  const soul = partnerSoul('a');
  store.setStyle('a', 'anime');
  assert.equal(partnerRevision('a'), before);
  assert.equal(partnerSoul('a'), soul);
  assert.equal(readPartnerShelf('b').style, 'clay');
  store.save('a', { name: '清风', avatar: 'pawel', soul: '记录进度', skills: [] });
  usePartners.setState({ shelves: {} });
  assert.equal(readPartnerShelf('a').style, 'anime');
  assert.equal(getActivePartner('a')?.avatar, 'pawel');
  store.select('a', null);
  assert.equal(readPartnerShelf('a').style, 'anime');
});

test('all gallery portraits can be saved, separate from the partner method or gender', () => {
  const store = fixture();
  assert.equal(new Set(portraitIds).size, 18);
  for (const avatar of portraitIds) {
    store.save('a', { avatar, name: 'custom-' + avatar, soul: '简洁', skills: ['matt/triage'] });
  }
  usePartners.setState({ shelves: {} });
  assert.equal(readPartnerShelf('a').custom.length, 18);
  assert.deepEqual(getActivePartner('a')?.skills, ['matt/triage']);
});
