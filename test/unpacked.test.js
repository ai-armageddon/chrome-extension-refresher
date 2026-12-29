'use strict';

// Run with: node --test
// Uses temporary folders only; it never talks to Chrome.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { inspectFolder } = require('../unpacked.js');

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ext-refresher-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const valid = { manifest_version: 3, name: 'Fixture', version: '1.0' };
let count = 0;
function fixture(manifest) {
  const dir = path.join(root, `fixture ${++count}`);
  fs.mkdirSync(dir);
  if (manifest !== undefined) {
    fs.writeFileSync(path.join(dir, 'manifest.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  }
  return dir;
}

test('accepts quoted paths, symlinks and manifest comments', () => {
  const dir = fixture('{ // note\n "manifest_version": 3, /* x */ "name": "A // B", "version": "1.0" }');
  const link = path.join(root, 'link');
  fs.symlinkSync(dir, link);
  const direct = inspectFolder(dir);
  assert.equal(direct.name, 'A // B');
  assert.match(direct.id, /^[a-p]{32}$/);
  assert.deepEqual(inspectFolder(`"${link}"`), direct);
});

test('a manifest key fixes the ID wherever the folder is', () => {
  const key = Buffer.from('any public key').toString('base64');
  const ids = [fixture({ ...valid, key }), fixture({ ...valid, key })].map((dir) => inspectFolder(dir).id);
  assert.equal(ids[0], ids[1]);
  assert.notEqual(ids[0], inspectFolder(fixture(valid)).id);
});

test('rejects folders Chrome could not load', () => {
  const cases = [
    ['', /enter the path/],
    ['relative/dir', /full path/],
    [path.join(root, 'missing'), /not found/],
    [path.join(fixture(valid), 'manifest.json'), /that is a file/],
    [fixture(), /no manifest/],
    [fixture('{ nope'), /not valid JSON/],
    [fixture('[]'), /object/],
    [fixture({ ...valid, name: '' }), /"name"/],
    [fixture({ ...valid, manifest_version: 2 }), /"manifest_version": 3/],
    [fixture({ ...valid, theme: {} }), /theme/],
    [fixture({ ...valid, key: '!' }), /"key"/],
  ];
  for (const [input, error] of cases) assert.throws(() => inspectFolder(input), error);
});
