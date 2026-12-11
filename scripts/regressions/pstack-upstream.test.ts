import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

test('bundled pstack matches every upstream file at the pinned revision', async () => {
  const root = path.resolve(import.meta.dirname, '../../apps/desktop/src-tauri/resources/pstack');
  const records: string[] = [];
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    assert.ok(entry.isFile(), entry.name);
    const file = path.join(entry.parentPath, entry.name);
    const bytes = await readFile(file);
    const blob = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    records.push(path.relative(root, file).split(path.sep).join('/') + '\0' + blob + '\n');
  }
  // SHA-256 of the sorted path / Git blob pairs from cursor/plugins at 98e32c3e.
  const actual = createHash('sha256').update(records.sort().join('')).digest('hex');
  assert.equal(actual, '8a08ca9c019956d2ee52a7a7a75b5455e62d0e8acb8c57e74a59686770ee9568');
});
