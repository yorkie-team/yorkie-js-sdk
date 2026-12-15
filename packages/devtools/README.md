# Yorkie Devtools

Yorkie Devtools is a Chrome extension for debugging Yorkie documents. It adds a `Yorkie 🐾` panel to Chrome DevTools that shows the document, the clients present on it, the changes that built it, and the connection and sync events around them.

For a step-by-step setup, see the [Devtools guide](https://yorkie.dev/docs/tools/devtools).

<img src="./screenshot.png" width="100%" alt="Yorkie Devtools panel with the status bar, History, the document tree, Presence and Notifications" />

## Installation

Download the extension from the [Chrome Web Store](https://chromewebstore.google.com/detail/yorkie-devtools/djhcelgbkggnbipeccnnbafbnljoikkc), then open Chrome DevTools (`⌥⌘I` on macOS, `Ctrl+Shift+I` elsewhere) and pick the `Yorkie 🐾` tab. If you do not see it, look in the `»` overflow menu of the DevTools tab bar.

## Enable Devtools for a document

The panel shows only documents created with the `enableDevtools` option. Turn it on in development builds only (see [Production safety](#production-safety)).

```javascript
const doc = new yorkie.Document('docKey', {
  // Devtools records changes and posts document data to the page.
  // Keep it off in production.
  enableDevtools: import.meta.env.DEV, // or process.env.NODE_ENV === 'development'
});
```

With `@yorkie-js/react`, pass the same option to `DocumentProvider`. `useYorkieDoc` takes it in its options too.

```jsx
<DocumentProvider docKey="docKey" enableDevtools={import.meta.env.DEV}>
  {children}
</DocumentProvider>
```

> Devtools requires `@yorkie-js/sdk` v0.4.18 or newer, the release that added the `enableDevtools` option. No development build is needed: the option is the only gate. The extension and the SDK are released together and share a version number, so keeping both on the same version avoids message-protocol drift.

## Production safety

`enableDevtools` is for development. While it is on, the SDK does the following for that document, whether or not a Devtools panel is open:

- It records the changes in memory: up to 1,000 change batches and 500 notifications per document. Past 1,000 batches the recording restarts from a snapshot of the whole document, so a page with frequent presence updates, such as cursors, serializes the document again every 1,000 batches.
- It attaches the raw change, and the document snapshot where one applies, to the document events it emits, so the payloads your own subscribers receive grow too.
- It keeps the recording on `window.docEventsForReplayByDocKey`, and while a panel is connected it posts the document contents and every change to the page with `window.postMessage`. Any script running on the page can read them, including third-party scripts and other extensions' content scripts.

Gate the option on a build-time development flag, such as `import.meta.env.DEV` in Vite or `process.env.NODE_ENV === 'development'` in webpack and Next.js, rather than on a value a user can change at runtime. Test for development rather than against production, so a build that leaves `NODE_ENV` unset keeps it off.

## A tour of the panel

- **Status bar**: connection, sync status (`Sync failed` when the last sync did not go through), the number of peers and changes, and a badge when Notifications holds a problem. Click the badge to open Notifications.
- **History**: the recorded changes on a strip, with Document and Presence filter chips and a text filter by path, actor or message. Selecting a change shows a summary of its operations, with the raw event under a disclosure, and replays the document to that point. A local change says whether the server has it: `Pushed (as of server seq N)` or `Pending`, and pending changes get a dashed ring on the strip. With an SDK older than this release the state reads as unknown.
- **Viewing the past**: while a past change is selected, a banner says which one; `Back to live` returns to the latest change.
- **Document**: the document tree with each element's CRDT type. Search the tree, copy a path or value, and open an element to see its details. Paths touched by the selected change are highlighted, and large containers start collapsed.
- **Presence**: the clients on the document, with each client's name, color and short ID; your own client is marked `(you)`.
- **Notifications**: events that are not changes, such as connection and sync status, auth errors, rejected writes and dropped local changes, each with a severity and a next step. `All` lists every event in the order it arrived, `Problems` shows only errors and warnings, and the pane opens by itself when an error arrives.

When the page has more than one document with Devtools enabled, pick one from the document selector. The panel follows the DevTools light or dark theme, and stacks its panes in one column when DevTools is narrower than 640px.

## Keyboard shortcuts

| Where                       | Key                     | Action                                                                                           |
| --------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------ |
| History change strip        | `←` / `→` or `↑` / `↓`  | Select the previous or next change                                                               |
| History change strip        | `PageUp` / `PageDown`   | Move 10 changes back or forward                                                                  |
| History change strip        | `Home`                  | Select the first change                                                                          |
| History change strip        | `End`                   | Select the latest change and go back to live                                                     |
| History, with a filter      | Navigation buttons      | With a filter set, the navigation buttons (and `←` / `→` outside the strip) jump between matches |
| History filter              | `Esc`                   | Clear the filter                                                                                 |
| Document                    | `⌘F` / `Ctrl+F`         | Focus the search                                                                                 |
| Document search             | `Esc`                   | Clear the search                                                                                 |
| Document and Presence trees | `↑` / `↓`               | Move between rows                                                                                |
| Document and Presence trees | `→` / `←`               | Expand or collapse a container, or go to parent                                                  |
| Document tree               | `Enter`                 | Open the details of the focused row                                                              |
| Document details            | `Esc`                   | Close the details                                                                                |
| Anywhere                    | `Tab` / `Shift` + `Tab` | Move between controls                                                                            |

## Recordings

Save what the panel shows to a file, and open it later or attach it to a bug report.

- **Export** in the top row downloads `yorkie-<document key>-<yyyymmdd-hhmmss>.json`: every recorded change, the Notifications events, the document's checkpoint, and the SDK and Devtools versions.
- **Import…** opens such a file, up to 20 MB. A banner says which file is shown and when it was exported; History, Document, Presence and Notifications work on it as on a live page. `Return to live page` goes back to the inspected page.

A recording contains the document contents and presence of every client in it, in plain text. Treat it like the data itself: remove secrets and personal data before you attach it to a public issue. Import only reads the file as JSON and checks every change and event before showing it, and refuses a file saved by a newer Devtools.

## Troubleshooting

**There is no `Yorkie 🐾` tab.** Check the `»` overflow menu of the DevTools tab bar. If it is not there either, make sure the extension is installed and enabled in `chrome://extensions`, then close and reopen DevTools.

**The panel says there is no Yorkie document.**

1. Create the document with `enableDevtools: true` (or your development flag), and check that the flag is actually true in the build you are running.
2. Make sure the page runs `@yorkie-js/sdk` v0.4.18 or newer.
3. Reload the page.

**History says replay stopped at a change.** The panel could not apply that change to the document it rebuilt, so it shows the document as of the change before it. This usually means the recording it received is incomplete. Reload the page to restart the recording; if it happens again, [open an issue](https://github.com/yorkie-team/yorkie-js-sdk/issues) with the error shown in the History pane.

**The oldest changes are missing.** The SDK keeps the latest 1,000 change batches per document. Older ones are folded into a starting snapshot, so History cannot go back past it.

**A notice says the page runs a newer SDK.** The page's `@yorkie-js/sdk` is a later release than the extension, so some views may be incomplete. Update the extension from `chrome://extensions`, or wait for the Chrome Web Store to update it.

## Development

To start developing with Yorkie Devtools, follow these steps:

1. Run `pnpm install` in root directory of the repository.
2. Run `pnpm devtools dev` in the root directory of the repository or `pnpm dev` in the project directory.
3. Open your Chrome browser and go to [chrome://extensions](chrome://extensions).
4. Enable "Developer mode."
5. Click on "Load unpacked" and select the output directory: `dist/chrome-mv3-dev` for `pnpm dev`, or `dist/chrome-mv3-prod` for `pnpm build`.

See [docs/design/devtools.md](../../docs/design/devtools.md) for how the panel talks to the SDK and how it is built.
