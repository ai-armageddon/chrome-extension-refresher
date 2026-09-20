const BASE = 'http://127.0.0.1:4141';
const POLL_MS = 1000;

let polling = false;
let reports = [];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getExtensions() {
  const all = await chrome.management.getAll();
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
      mayDisable: ext.mayDisable,
      mayEnable: ext.mayEnable !== false,
    }));
}

async function execute(cmd) {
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
      } else {
        const want = cmd.type === 'enable';
        if (info.enabled !== want) await chrome.management.setEnabled(id, want);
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
    const body = { selfId: chrome.runtime.id, exts, reports };
    const res = await fetch(`${BASE}/api/bridge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return;
    reports = [];
    const data = await res.json();
    for (const cmd of data.cmds || []) {
      const results = await execute(cmd);
      reports.push({ cid: cmd.cid, type: cmd.type, results });
    }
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
