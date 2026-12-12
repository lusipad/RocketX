import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';

const root = join(import.meta.dirname, '../../apps/desktop/src-tauri/resources/partner-packs');
const catalog = JSON.parse(readFileSync(join(root, 'catalog.json'), 'utf8'));
const expected = { matt: 27, garry: 10, jesse: 15, pawel: 72, baoyu: 10 };

test('partner reference packs match the pinned catalog without scripts being executed', () => {
  assert.deepEqual(Object.keys(catalog).sort(), Object.keys(expected).sort());
  for (const [id, count] of Object.entries(expected)) {
    const { commit, sha256, skills } = catalog[id];
    assert.match(commit, /^[a-f0-9]{40}$/);
    assert.equal(Object.keys(skills).length, count);
    const archive = readFileSync(join(root, id + '.tar.gz'));
    assert.equal(createHash('sha256').update(archive).digest('hex'), sha256, id);
    const tar = gunzipSync(archive, { maxOutputLength: 8 * 1024 * 1024 });
    const files = new Set<string>();
    const entries: Record<string, string> = {};
    // The packer emits only short USTAR regular-file records, no PAX, links or long names.
    for (let pos = 0; tar[pos]; ) {
      const path = tar.toString('utf8', pos, pos + 100).split('\0')[0];
      const octal = (offset: number, length: number) =>
        Number.parseInt(tar.toString('ascii', pos + offset, pos + offset + length), 8);
      assert.match(path, /^[\w-][\w./-]+$/);
      assert.ok(!path.split('/').some((part) => !part || part === '..' || part.startsWith('.')), path);
      assert.ok(!files.has(path.toLowerCase()), path);
      files.add(path.toLowerCase());
      assert.equal(tar[pos + 156], 48, path);
      assert.equal(octal(100, 8), 0o444, path);
      const size = octal(124, 12);
      assert.ok(size <= 512 * 1024 && pos + 512 + size <= tar.length, path);
      const body = tar.toString('utf8', pos + 512, pos + 512 + size);
      if (path === 'LICENSE') assert.match(body, /MIT License/);
      if (path.endsWith('/SKILL.md')) {
        const name = body.match(/^name:\s*['"]?([\w-]+)/m)?.[1];
        assert.ok(name && !Object.hasOwn(entries, name), path);
        entries[name] = path;
      }
      pos += 512 + Math.ceil(size / 512) * 512;
    }
    assert.ok(files.has('license'), id);
    assert.deepEqual(entries, skills, id);
    if (id === 'garry') {
      assert.ok(files.has('notice.md') && files.has('licenses/apache-2.0.txt'));
      assert.ok(files.has('office-hours/sections/preamble.md'));
    }
    if (id === 'baoyu') assert.ok(!Object.keys(skills).some((name) => /danger|image-gen|post-to/.test(name)));
  }
});
