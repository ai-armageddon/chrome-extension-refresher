'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');

const MAX_MANIFEST_BYTES = 1_000_000;

// Chrome's ID: the first 16 bytes of a SHA-256, written with a-p instead of 0-f.
function idFrom(bytes) {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 32)
    .replace(/./g, (digit) => 'abcdefghijklmnop'[parseInt(digit, 16)]);
}

// A manifest "key" fixes the ID; otherwise Chrome derives it from the folder's real path.
function extensionId(dir, key) {
  if (key === undefined) {
    if (process.platform !== 'win32') return idFrom(Buffer.from(dir, 'utf8'));
    return idFrom(Buffer.from(dir.replace(/^[a-z]:/, (drive) => drive.toUpperCase()), 'utf16le'));
  }
  const base64 = typeof key === 'string' ? key.replace(/-----[^-]+-----/g, '').replace(/\s/g, '') : '';
  if (!base64 || base64.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new Error('manifest.json has an invalid "key"');
  return idFrom(Buffer.from(base64, 'base64'));
}

// Chrome allows comments in manifest.json; JSON.parse doesn't.
function parseManifest(text) {
  const bare = text.replace(/^\uFEFF/, '')
    .replace(/"(?:\\.|[^"\\])*"|\/\/.*|\/\*[\s\S]*?(?:\*\/|$)/g, (part) => (part[0] === '"' ? part : ' '));
  let manifest;
  try {
    manifest = JSON.parse(bare);
  } catch (err) {
    throw new Error(`manifest.json is not valid JSON: ${err.message}`);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('manifest.json must contain an object');
  }
  return manifest;
}

// Reads a folder without changing it. Passing here doesn't mean Chrome will accept the extension.
function inspectFolder(input) {
  let typed = typeof input === 'string' ? input.trim().replace(/^(["'])(.*)\1$/, '$2') : '';
  if (/^~(?=$|[/\\])/.test(typed)) typed = os.homedir() + typed.slice(1);
  if (!typed) throw new Error('enter the path of an extension folder');
  if (!path.isAbsolute(typed)) throw new Error('enter the full path, starting from the root or ~');

  let dir;
  try {
    dir = fs.realpathSync.native(typed);
  } catch (err) {
    throw new Error(err.code === 'ENOENT' ? 'folder not found' : `can't open that folder (${err.code})`);
  }
  if (!fs.statSync(dir).isDirectory()) throw new Error('that is a file; enter the folder that contains manifest.json');

  const file = path.join(dir, 'manifest.json');
  let text;
  try {
    const info = fs.statSync(file);
    if (!info.isFile() || info.size > MAX_MANIFEST_BYTES) throw new Error('manifest.json is not a normal file');
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error('no manifest.json in that folder');
    throw err.code ? new Error(`can't read manifest.json (${err.code})`) : err;
  }

  const manifest = parseManifest(text);
  // The bridge only lists extensions, so these could never be confirmed.
  if (manifest.theme || manifest.app) throw new Error('that is a theme or app, not an extension');
  for (const field of ['name', 'version']) {
    if (typeof manifest[field] !== 'string' || !manifest[field].trim()) {
      throw new Error(`manifest.json needs a "${field}"`);
    }
  }
  if (manifest.manifest_version !== 3) throw new Error('manifest.json needs "manifest_version": 3');
  return {
    id: extensionId(dir, manifest.key),
    path: dir,
    name: manifest.name.startsWith('__MSG_') ? path.basename(dir) : manifest.name,
    version: manifest.version,
  };
}

module.exports = { inspectFolder };
