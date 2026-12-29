'use strict';

// Never opens a real folder window: osascript is replaced with harmless commands.
const test = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');

const realExecFile = childProcess.execFile;
let replacement;
let limit;
childProcess.execFile = (cmd, args, options, done) => {
  limit = options.timeout;
  return realExecFile(...replacement, { ...options, timeout: 200 }, done);
};
Object.defineProperty(process, 'platform', { value: 'darwin' });
const { chooseFolder } = require('../picker.js');

const hang = [process.execPath, ['-e', 'setTimeout(() => {}, 5000)']];

test('gives up on a folder window left open, then works again', async () => {
  replacement = hang;
  await assert.rejects(chooseFolder(), /waiting too long/);
  assert.equal(limit, 5 * 60_000);
  replacement = ['/bin/echo', ['"/some/folder"']];
  assert.equal(await chooseFolder(), '/some/folder');
});

test('cancelling, failing and leaving never return a folder', async () => {
  replacement = ['/bin/echo', ['null']];
  assert.equal(await chooseFolder(), null);
  replacement = ['/bin/echo', ['not json']];
  await assert.rejects(chooseFolder(), /couldn't open/);
  replacement = hang;
  const leaving = new AbortController();
  const waiting = chooseFolder(leaving.signal);
  await assert.rejects(chooseFolder(), /already open/);
  leaving.abort();
  await assert.rejects(waiting);
});
