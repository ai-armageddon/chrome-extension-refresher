const BASE = 'http://127.0.0.1:4141';
const POLL_MS = 1000;

let polling = false;
let reports = [];
let icons = [];
let readingIcons = false;

const DAY_MS = 24 * 60 * 60 * 1000;
const bootedAt = Date.now();

// Extension id -> { at, here }: when it last started, and whether this app did it.
const startsReady = chrome.storage.local.get('starts').then(({ starts }) => starts || {});
// chrome.storage.session empties when Chrome restarts, so this is the first run since then.
const settledAt = chrome.storage.session.get('settledAt').then(async (saved) => {
  if (saved.settledAt) return saved.settledAt;
  await chrome.storage.session.set({ settledAt: bootedAt + 10_000 });
  return bootedAt + 10_000;
});

async function recordStart(id, here) {
  const at = Date.now();
  const starts = await startsReady;
  // Our own restarts also raise onEnabled; don't let that relabel them.
  if (!here && starts[id]?.here && at - starts[id].at < 3000) return;
  starts[id] = { at, here };
  for (const key of Object.keys(starts)) if (at - starts[key].at > DAY_MS) delete starts[key];
  await chrome.storage.local.set({ starts });
}

// Fires for restarts made anywhere, including the reload button in chrome://extensions.
chrome.management.onEnabled.addListener(async (ext) => {
  // Everything starts when Chrome does; that isn't a restart worth showing.
  if (Date.now() < await settledAt) return;
  recordStart(ext.id, false);
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Smallest icon that stays sharp in the dashboard, or the largest one there is.
function iconUrl(ext) {
  const sorted = [...(ext.icons || [])].sort((a, b) => a.size - b.size);
  return (sorted.find((icon) => icon.size >= 64) || sorted.at(-1))?.url;
}

// Runs beside the poll loop so a slow icon can't hold up refreshes.
async function readIcons(wanted) {
  if (readingIcons) return;
  readingIcons = true;
  const items = [];
  for (const { id, key } of wanted) {
    const url = iconUrl(await chrome.management.get(id).catch(() => ({})));
    items.push({ id, key, url });
  }
  try {
    await chrome.offscreen.createDocument({
      url: 'icons.html',
      reasons: ['DOM_PARSER'],
      justification: 'Draw extension icons to a canvas for the local dashboard',
    });
    const found = await Promise.race([chrome.runtime.sendMessage({ type: 'icons', items }), sleep(5000)]);
    icons = found || items.map(({ id, key }) => ({ id, key, data: null }));
  } catch (err) {
    console.warn('Could not read icons', err);
  } finally {
    await chrome.offscreen.closeDocument().catch(() => {});
    readingIcons = false;
  }
}

async function getExtensions() {
  const all = await chrome.management.getAll();
  const starts = await startsReady;
  return all
    .filter((ext) => ext.type === 'extension')
    .map((ext) => ({
      id: ext.id,
      self: ext.id === chrome.runtime.id,
      name: ext.name,
      shortName: ext.shortName || '',
      version: ext.version,
      enabled: ext.enabled,
      installType: ext.installType,
      hasIcon: !!(ext.icons && ext.icons.length),
      startedAt: starts[ext.id]?.at,
      startedHere: starts[ext.id]?.here,
      mayDisable: ext.mayDisable,
      mayEnable: ext.mayEnable !== false,
    }));
}

async function execute(cmd) {
  if (cmd.type === 'open-extensions') {
    // Chrome has no API for loading a folder; the most we can do is open the page that can.
    return [await chrome.tabs.create({ url: 'chrome://extensions/' })
      .then(() => ({ ok: true }), (err) => ({ ok: false, error: String(err?.message || err) }))];
  }
  const out = [];
  for (const id of cmd.ids) {
    try {
      if (id === chrome.runtime.id) throw new Error('refusing to modify the bridge itself');
      const info = await chrome.management.get(id);
      if (cmd.type === 'reload') {
        if (info.enabled) {
          await chrome.management.setEnabled(id, false);
          await sleep(300);
        }
        await chrome.management.setEnabled(id, true);
        await recordStart(id, true);
      } else {
        const want = cmd.type === 'enable';
        if (info.enabled !== want) {
          await chrome.management.setEnabled(id, want);
          if (want) await recordStart(id, true);
        }
      }
      out.push({ id, ok: true });
    } catch (err) {
      out.push({ id, ok: false, error: String((err && err.message) || err) });
    }
  }
  return out;
}

async function poll() {
  if (polling) return;
  polling = true;
  try {
    const exts = await getExtensions();
    const body = { selfId: chrome.runtime.id, boot: bootedAt, canOpenExtensions: true, exts, reports, icons };
    const res = await fetch(`${BASE}/api/bridge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return;
    reports = [];
    icons = icons.filter((icon) => !body.icons.includes(icon));
    const data = await res.json();
    // Reloads this extension from disk; onInstalled then starts the new copy polling.
    if (data.restart) return chrome.runtime.reload();
    for (const cmd of data.cmds || []) {
      const results = await execute(cmd);
      reports.push({ cid: cmd.cid, type: cmd.type, results });
    }
    if (data.wantIcons?.length) readIcons(data.wantIcons);
  } catch {
    return;
  } finally {
    polling = false;
  }
}

setInterval(poll, POLL_MS);
setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), 20_000);

chrome.alarms.create('bridge-watchdog', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => poll());
chrome.runtime.onStartup.addListener(() => poll());
chrome.runtime.onInstalled.addListener(() => poll());
chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: `${BASE}/` }));

poll();
