'use strict';

const { execFile } = require('node:child_process');

const TIMEOUT_MS = 5 * 60_000;

// Browsers never tell a page the full path of a chosen folder, so the server shows the system's own
// folder window. It runs inside osascript itself, so it doesn't need permission to control other apps.
const MAC_SCRIPT = `
ObjC.import('AppKit');
const app = $.NSApplication.sharedApplication;
app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
const panel = $.NSOpenPanel.openPanel;
panel.canChooseFiles = false;
panel.canChooseDirectories = true;
panel.allowsMultipleSelection = false;
panel.message = 'Choose the extension folder that contains manifest.json';
panel.prompt = 'Choose';
panel.level = $.NSModalPanelWindowLevel;
app.activateIgnoringOtherApps(true);
const answer = panel.runModal;
JSON.stringify(answer == $.NSModalResponseOK ? ObjC.unwrap(panel.URL.path) : null);
`;

const canBrowse = process.platform === 'darwin';
let open = false;

// Resolves to the chosen path, or null if the window was cancelled. macOS sometimes fails to connect
// to its folder service; dismissing that error also counts as cancelled.
function chooseFolder(signal) {
  if (!canBrowse) return Promise.reject(new Error('Browse only works on macOS; paste the path instead'));
  if (open) return Promise.reject(new Error('a folder window is already open'));
  open = true;
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_SCRIPT], { signal, timeout: TIMEOUT_MS }, (err, out) => {
      open = false;
      if (err?.killed) return reject(new Error('the folder window was closed after waiting too long'));
      try {
        if (err) throw err;
        resolve(JSON.parse(out));
      } catch {
        reject(new Error("couldn't open a folder window; paste the path instead"));
      }
    });
  });
}

module.exports = { canBrowse, chooseFolder };
