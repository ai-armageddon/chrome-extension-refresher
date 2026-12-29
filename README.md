# ext-refresher

A local dashboard for Chrome extensions. When you're working on several unpacked extensions, select the ones you're editing and refresh them together after a change. The dashboard remembers your selection the next time you open it.

![Extension dashboard with a blue Bridge card, separate In development and Published lists, Color Sampler and Layout Lens selected, and the bridge online](docs/media/dashboard.png)

## Quick start

You'll need Chrome, Node.js, and a local copy of this repository. The server uses only Node's built-in modules.

1. From the repository root, start the server and leave it running.

   ```sh
   node server.js
   ```

2. In Chrome, open `chrome://extensions` and turn on **Developer mode**. Click **Load unpacked** and choose the [bridge directory](bridge/) inside this repository.
3. Click **Ext Refresher Bridge** in Chrome's extensions menu or open the [local dashboard](http://127.0.0.1:4141/). When the header says **Bridge online**, check an extension and click **Refresh**. The footer shows the latest result.

## Keyboard demo

Press **⌘F** and type part of a name. **Enter** selects the highlighted result and **⇧Enter** selects them all. Then **⌘Enter** refreshes your selection, or **⌥Enter** turns it on or off. The table below has the Windows keys. The screenshots and demo use fictional extension data.

![Six-step demo: searching for la, selecting both results with Shift+Enter, turning them off, refreshing them, and clearing the search](docs/media/keyboard-demo.gif)

| Action | macOS | Windows |
| --- | --- | --- |
| Open or close the actions menu | ⌘K | Ctrl+K |
| Focus the extension filter and select its current text | ⌘F | Ctrl+F |
| Move through the results, from the filter | ↑ / ↓ | ↑ / ↓ |
| Select or deselect the highlighted result, from the filter | Enter | Enter |
| Select or deselect every result | ⇧Enter | Shift+Enter |
| Refresh the selected extensions | ⌘Enter | Ctrl+Enter |
| Turn the selected extensions on, or off if they're all on | ⌥Enter | Alt+Enter |
| Clear the filter | Esc | Esc |
| Move between actions in the menu | ↑ / ↓ | ↑ / ↓ |
| Run the highlighted action or the first available match | Enter | Enter |
| Dismiss the menu | Esc | Esc |

The row under the filter shows which shortcuts work right now and what each one will do, including how many selected extensions the current filter is hiding.

![Actions menu filtered to show Refresh, Enable, and Disable for two selected extensions](docs/media/actions.png)

## Reading the list

- **The bridge.** It has its own blue card at the top. **Restart Bridge** reloads it from disk and shows progress until it's back. It can't be selected or turned off here, because the dashboard needs it to talk to Chrome.
- **Two groups.** Other unpacked extensions appear under **In development**. Everything else, including Chrome Web Store installs, appears under **Published**. Selected extensions move to the top of their group when you aren't searching.
- **Icons.** Each row shows the extension's own icon, or a blank tile if it doesn't have one.
- **Recent starts.** The time beside **↻** shows how long ago an extension last started, for up to 24 hours. It counts restarts made in `chrome://extensions` as well as here; hover over it to see which. Starts caused by opening Chrome aren't counted.

## Working with a selection

- **Find an extension.** Filter by name or ID. If no name matches what you typed, small typos are forgiven, so `layuot` still finds Layout Lens. The actions menu works the same way. Check **Dev only** to show unpacked development extensions.
- **Choose what to act on.** Check individual rows, use the keyboard shortcuts above, or type an extension's name in the actions menu and choose **Add … to selection** or **Remove … from selection**. These commands change the dashboard selection. Filtering the list preserves your picks, including hidden ones.
- **Refresh, enable, or disable.** The toolbar applies the action to the entire selection. For a single extension, use its row's **↻** button or on/off switch. Refresh briefly disables an enabled extension and enables it again. A selected extension that was disabled will end up enabled after a bulk refresh.

## Adding an unpacked extension

Chrome doesn't let a web page or an extension load a folder, so ext-refresher can't do this step for you. It handles what comes before and after:

1. Click **Add unpacked…**, then **Browse…** to choose the folder that contains `manifest.json`. You can also paste its full path and click **Check**. This catches a missing folder or a broken manifest and works out which ID Chrome will give the extension.
2. Click **Open chrome://extensions**. Turn on **Developer mode** if it's off, click **Load unpacked**, and choose the folder. **Copy path** helps here: on macOS, press ⇧⌘G in the folder window and paste.
3. Go back to the dashboard. It says the extension is loaded only once Chrome lists that ID.

Browse only checks the folder; it doesn't load it, so you choose it once more in Chrome. The window is opened by the local server, because browsers don't tell a page the full path of a chosen folder. Browse is macOS only; on other systems, paste the path.

What it can't do:

- See errors from **Load unpacked**. If Chrome rejects the folder, the reason appears in `chrome://extensions` and the dashboard keeps waiting. The check covers only the basics of the manifest.
- Tell whether **Developer mode** is on, or turn it on.
- Add themes, Chrome apps, or Manifest V2 extensions.

## Updating

After pulling changes, restart the server, reload the dashboard, then click **Restart Bridge**. If you're coming from a bridge older than 1.2.0, reload it once in `chrome://extensions` instead; the header reminds you. The **Open chrome://extensions** button needs bridge 1.3.0.

## How it works

The Node server listens on `127.0.0.1:4141`. The bridge reads the extension list through Chrome's `management` API, polls the server for queued actions, and reports results back to the dashboard. When you check a folder to add, the server reads its `manifest.json` and nothing else. The server keeps the live inventory and recent results in memory. The dashboard saves selected extension IDs in the browser's local storage, and the bridge saves recent start times in its own extension storage.

If the header stays **Bridge offline**, check that the server is running on port `4141` and that **Ext Refresher Bridge** is enabled in the Chrome profile you want to manage.
