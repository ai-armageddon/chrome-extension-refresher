#!/usr/bin/env node
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { inspectFolder } = require('./unpacked.js');
const { canBrowse, chooseFolder } = require('./picker.js');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 4141);
const UI = fs.readFileSync(path.join(__dirname, 'ui.html'));
const RESTART_TIMEOUT_MS = 20_000;
const OPEN_TIMEOUT_MS = 10_000;
const ID_RE = /^[a-p]{32}$/;

const state = {
  exts: [],
  selfId: '',
  lastSeen: 0,
  boot: 0, // When the running bridge started; bridges before 1.2.0 don't send it.
  canOpenExtensions: false, // Bridges before 1.3.0 can't open chrome://extensions.
  restart: null, // { at, boot } while waiting for a new copy of the bridge.
  queue: [],
  inflight: new Map(),
  results: [],
  icons: new Map(),
};

// Changes when an icon may have, so the bridge only sends each one once.
function iconKey(ext) {
  return `${ext.version}-${ext.startedAt || 0}`;
}

function storeIcons(list) {
  for (const { id, key, data } of list) {
    if (!ID_RE.test(id)) continue;
    const base64 = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(data)?.[1];
    // Keep failures too, so a broken icon isn't requested on every poll.
    state.icons.set(id, { key, png: base64 ? Buffer.from(base64, 'base64') : null });
  }
  const installed = new Set(state.exts.map((ext) => ext.id));
  for (const id of state.icons.keys()) if (!installed.has(id)) state.icons.delete(id);
}

function withIcon(ext) {
  const icon = state.icons.get(ext.id);
  if (!ext.hasIcon || !icon) return ext;
  if (!icon.png) return { ...ext, hasIcon: false };
  return { ...ext, icon: `/api/icon?id=${ext.id}&v=${encodeURIComponent(icon.key)}` };
}

function json(res, code, body) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2_000_000) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function originOk(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (origin.startsWith('chrome-extension://')) return true;
  const host = req.headers.host;
  return origin === `http://${host}` || origin === `https://${host}`;
}

// Stricter than originOk: other extensions and rebound hostnames can't use these routes to probe the disk.
function fromDashboard(req) {
  const origin = req.headers.origin;
  return !origin || origin === `http://${HOST}:${PORT}` || origin === `http://localhost:${PORT}`;
}

function bridgeOnline() {
  return Date.now() - state.lastSeen < 5000;
}

function parseBool(value) {
  return value === true || value === 'true' || value === '1' || value === 'yes';
}

async function readArgs(req, url) {
  if (req.method === 'GET') {
    const ids = (url.searchParams.get('ids') || url.searchParams.get('id') || '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    return {
      ids,
      enabled: url.searchParams.has('enabled') ? parseBool(url.searchParams.get('enabled')) : undefined,
    };
  }
  const raw = await readBody(req);
  if (!raw.trim()) return { ids: [] };
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new Error('invalid JSON body');
  }
  const ids = Array.isArray(body.ids) ? body.ids : body.id ? [body.id] : [];
  return { ids: ids.filter((id) => typeof id === 'string'), enabled: body.enabled };
}

function enqueue(type, ids, enabled) {
  const invalid = ids.filter((id) => !ID_RE.test(id));
  if (invalid.length) throw new Error(`invalid extension id: ${invalid.join(', ')}`);
  const unique = [...new Set(ids)].filter((id) => id !== state.selfId);
  const skipped = new Set(ids).size - unique.length;
  for (const id of unique) {
    state.queue.push({ cid: randomUUID(), type, ids: [id], enabled, queuedAt: Date.now() });
  }
  return { queued: unique.length, skipped };
}

function finishRestart(error) {
  state.restart = null;
  state.results.unshift({
    cid: randomUUID(),
    type: 'bridge restart',
    at: Date.now(),
    results: [{ id: state.selfId, ok: !error, error }],
  });
}

// Forget unanswered requests, so a bridge that reconnects later doesn't open a tab out of nowhere.
function expireOpens() {
  const now = Date.now();
  state.queue = state.queue.filter((cmd) => {
    if (cmd.type !== 'open-extensions' || now - cmd.queuedAt <= OPEN_TIMEOUT_MS) return true;
    state.results.unshift({
      cid: cmd.cid,
      type: cmd.type,
      at: now,
      results: [{ ok: false, error: 'no response from bridge' }],
    });
    return false;
  });
}

function sweep() {
  expireOpens();
  const now = Date.now();
  if (state.restart && now - state.restart.at > RESTART_TIMEOUT_MS) {
    finishRestart('the bridge did not come back; reload it in chrome://extensions');
  }
  for (const [cid, cmd] of state.inflight) {
    if (now - cmd.queuedAt > 60_000) {
      state.inflight.delete(cid);
      state.results.unshift({
        cid,
        type: cmd.type,
        at: now,
        results: (cmd.ids.length ? cmd.ids : [undefined])
          .map((id) => ({ id, ok: false, error: 'no response from bridge' })),
      });
    }
  }
  state.results = state.results.slice(0, 20);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const pathname = url.pathname;
  try {
    if (!originOk(req)) return json(res, 403, { ok: false, error: 'cross-origin request rejected' });

    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(UI);
    }
    if (req.method === 'GET' && pathname === '/favicon.ico') {
      res.writeHead(204);
      return res.end();
    }

    if (req.method === 'GET' && pathname === '/api/state') {
      sweep();
      return json(res, 200, {
        ok: true,
        bridge: {
          online: bridgeOnline(),
          lastSeen: state.lastSeen,
          selfId: state.selfId,
          canRestart: !!state.boot,
          canOpenExtensions: state.canOpenExtensions,
          restarting: !!state.restart,
        },
        canBrowse,
        exts: state.exts.map(withIcon),
        pending: state.queue.length + state.inflight.size,
        results: state.results.slice(0, 8),
      });
    }

    if (req.method === 'GET' && pathname === '/api/icon') {
      const icon = state.icons.get(url.searchParams.get('id'));
      if (!icon?.png) return json(res, 404, { ok: false, error: 'no icon' });
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=86400',
      });
      return res.end(icon.png);
    }

    if (req.method === 'POST' && pathname === '/api/restart-bridge') {
      if (!bridgeOnline()) throw new Error('bridge offline');
      if (!state.boot) throw new Error('reload the bridge once in chrome://extensions first');
      state.restart ??= { at: Date.now(), boot: state.boot };
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && pathname === '/api/choose-folder') {
      // Browsers always send an Origin with a POST, so this only opens a window for the dashboard.
      if (!req.headers.origin || !fromDashboard(req)) {
        return json(res, 403, { ok: false, error: 'only the dashboard can do this' });
      }
      // Closing the dialog or the tab closes the folder window too.
      const gone = new AbortController();
      res.on('close', () => gone.abort());
      return json(res, 200, { ok: true, path: await chooseFolder(gone.signal) });
    }

    if (req.method === 'POST' && (pathname === '/api/check-folder' || pathname === '/api/open-extensions')) {
      if (!fromDashboard(req)) return json(res, 403, { ok: false, error: 'only the dashboard can do this' });
      const raw = await readBody(req);
      if (!bridgeOnline()) throw new Error('bridge offline');
      if (pathname === '/api/check-folder') {
        let body;
        try {
          body = JSON.parse(raw);
        } catch {
          throw new Error('invalid JSON body');
        }
        const folder = inspectFolder(body?.path);
        const installed = state.exts.find((ext) => ext.id === folder.id);
        return json(res, 200, { ok: true, folder, installed: installed?.installType });
      }
      if (!state.canOpenExtensions) throw new Error('restart the bridge to update it first');
      const cid = randomUUID();
      state.queue.push({ cid, type: 'open-extensions', ids: [], queuedAt: Date.now() });
      return json(res, 200, { ok: true, cid });
    }

    if (req.method === 'POST' && pathname === '/api/bridge') {
      const raw = await readBody(req);
      let body = {};
      try {
        body = raw.trim() ? JSON.parse(raw) : {};
      } catch {
        throw new Error('invalid JSON body');
      }
      state.lastSeen = Date.now();
      if (typeof body.selfId === 'string') state.selfId = body.selfId;
      state.boot = Number(body.boot) || 0;
      state.canOpenExtensions = body.canOpenExtensions === true;
      if (state.restart && state.boot !== state.restart.boot) finishRestart();
      if (Array.isArray(body.exts)) state.exts = body.exts;
      if (Array.isArray(body.icons)) storeIcons(body.icons);
      if (Array.isArray(body.reports)) {
        for (const report of body.reports) {
          const cmd = state.inflight.get(report.cid);
          state.inflight.delete(report.cid);
          state.results.unshift({
            cid: report.cid,
            type: cmd ? cmd.type : 'action',
            at: Date.now(),
            results: Array.isArray(report.results) ? report.results : [],
          });
        }
        state.results = state.results.slice(0, 20);
      }
      expireOpens();
      const cmds = [];
      while (state.queue.length && cmds.length < 50) {
        const cmd = state.queue.shift();
        state.inflight.set(cmd.cid, cmd);
        cmds.push({ cid: cmd.cid, type: cmd.type, ids: cmd.ids });
      }
      const wantIcons = state.exts
        .filter((ext) => ext.hasIcon && state.icons.get(ext.id)?.key !== iconKey(ext))
        .slice(0, 20)
        .map((ext) => ({ id: ext.id, key: iconKey(ext) }));
      // Let queued actions finish and report first, or their results would be lost.
      const restart = !!state.restart && !state.inflight.size;
      return json(res, 200, { ok: true, cmds, wantIcons, restart });
    }

    if ((req.method === 'POST' || req.method === 'GET') && (pathname === '/api/reload' || pathname === '/api/toggle')) {
      const args = await readArgs(req, url);
      if (pathname === '/api/toggle') {
        if (typeof args.enabled !== 'boolean') {
          return json(res, 400, { ok: false, error: 'enabled=true|false required' });
        }
        const type = args.enabled ? 'enable' : 'disable';
        return json(res, 200, { ok: true, type, ...enqueue(type, args.ids, args.enabled) });
      }
      return json(res, 200, { ok: true, type: 'reload', ...enqueue('reload', args.ids, true) });
    }

    return json(res, 404, { ok: false, error: 'not found' });
  } catch (err) {
    return json(res, 400, { ok: false, error: String((err && err.message) || err) });
  }
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is in use — try: PORT=${PORT + 1} node server.js`);
  } else {
    console.error(err);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`ext-refresher running at http://${HOST}:${PORT}`);
  console.log('Bridge install (one time): chrome://extensions → Developer mode → Load unpacked → select the bridge/ folder');
});
