'use strict';

// Run with: node --test
// Uses temporary folders and its own port; it never talks to Chrome or a running dashboard.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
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
    [fixture({ ...valid, key: 'abc' }), /"key"/],
    [fixture('/* '.repeat(300_000)), /not valid JSON/],
  ];
  for (const [input, error] of cases) assert.throws(() => inspectFolder(input), error);
});

test('server routes', async (t) => {
  const port = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
  // Stands in for the macOS folder window: answers from a file, or stays open until killed if there isn't one.
  const answer = path.join(root, 'answer.json');
  const killed = path.join(root, 'killed');
  const stub = path.join(root, 'stub.js');
  fs.writeFileSync(stub, `
    const fs = require('node:fs');
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    require('node:child_process').execFile = (cmd, args, { signal }, done) => {
      if (fs.existsSync(${JSON.stringify(answer)})) return done(null, fs.readFileSync(${JSON.stringify(answer)}, 'utf8'));
      signal.addEventListener('abort', () => {
        fs.writeFileSync(${JSON.stringify(killed)}, '');
        done(new Error('aborted'));
      });
    };`);
  const server = spawn(process.execPath, ['-r', stub, path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => server.kill());
  await new Promise((resolve, reject) => {
    server.stdout.once('data', resolve);
    server.once('exit', () => reject(new Error('server exited')));
  });

  const base = `http://127.0.0.1:${port}`;
  const post = async (route, body, headers = {}) => {
    const res = await fetch(base + route, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: res.status, ...(await res.json()) };
  };
  const dir = fixture(valid);
  const { id } = inspectFolder(dir);

  assert.equal((await post('/api/check-folder', { path: dir })).error, 'bridge offline');

  await post('/api/bridge', { selfId: 'a'.repeat(32), boot: 1, exts: [] });
  assert.match((await post('/api/open-extensions', {})).error, /restart the bridge/);
  const checked = await post('/api/check-folder', { path: dir }, { origin: base });
  assert.equal(checked.folder.id, id);
  assert.equal(checked.installed, undefined);

  for (const origin of ['https://example.com', `chrome-extension://${'b'.repeat(32)}`]) {
    assert.equal((await post('/api/check-folder', { path: dir }, { origin })).status, 403);
  }

  const bridge = { selfId: 'a'.repeat(32), boot: 1, canOpenExtensions: true, exts: [{ id, installType: 'development' }] };
  await post('/api/bridge', bridge);
  assert.equal((await post('/api/check-folder', { path: dir })).installed, 'development');
  const { cid } = await post('/api/open-extensions', {});
  assert.deepEqual((await post('/api/bridge', bridge)).cmds, [{ cid, type: 'open-extensions', ids: [] }]);
  await post('/api/bridge', { ...bridge, reports: [{ cid, results: [{ ok: false, error: 'no window' }] }] });
  const { results } = await (await fetch(`${base}/api/state`)).json();
  assert.equal(results[0].cid, cid);
  assert.equal(results[0].results[0].error, 'no window');

  const choose = (origin) => post('/api/choose-folder', {}, origin ? { origin } : {});
  for (const origin of [undefined, 'null', 'https://example.com', `chrome-extension://${'b'.repeat(32)}`]) {
    assert.equal((await choose(origin)).status, 403);
  }
  fs.writeFileSync(answer, JSON.stringify(dir));
  assert.equal((await choose(base)).path, dir);
  fs.writeFileSync(answer, 'null');
  assert.equal((await choose(base)).path, null);
  fs.rmSync(answer);
  const leaving = new AbortController();
  const waiting = fetch(`${base}/api/choose-folder`, { method: 'POST', headers: { origin: base }, signal: leaving.signal });
  waiting.catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.match((await choose(base)).error, /already open/);
  leaving.abort();
  for (let i = 0; i < 40 && !fs.existsSync(killed); i++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(fs.existsSync(killed));

  // Existing actions still queue as before.
  assert.equal((await post('/api/reload', { ids: [id] })).queued, 1);
  assert.equal((await post('/api/bridge', bridge)).cmds[0].type, 'reload');
});
