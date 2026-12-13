---
created: 2024-01-24
updated: 2026-12-13
tags: [devtools, chrome-extension, debugging]
---

# Devtools

## Summary

Yorkie Devtools (`packages/devtools`) is a Chrome extension designed to assist in debugging Yorkie. The devtools extension consists of a `panel` that displays Yorkie data and a `content script` for communication. This document examines the configuration of the extension and explains how it communicates with the yorkie-js-sdk.

### Goals

This document aims to help new SDK contributors understand overall message flow of the extension.

### Non-Goals

While this document explains the communication process and data flow within devtools, it does not cover the specifics of the data exchanged. How the panel holds and presents what it receives is outlined in "Panel Architecture".

## Proposal Details

### Devtools Extension Configuration and Message Flow

A Chrome extension consists of various files, including popups, content scripts, background scripts, etc. Among them, Yorkie Devtools utilizes a `devtools panel` to display Yorkie data and a `content script` to communicate with the SDK.

- [Devtools Panels](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/user_interface/devtools_panels)
  - When an extension provides tools useful for developers, it can add a UI for them within the browser's developer tools as a new panel.
  - `Yorkie 🐾` panel displays Yorkie data and is built using React. (`packages/devtools/src/devtools/panel/index.tsx`)
- [Content Scripts](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Content_scripts)
  - Content scripts are injected into web pages within the browser and share the context with the page, allowing access to the page's content using DOM APIs. (`packages/devtools/src/content.ts`)

<img width="500" alt="Devtools Extension" src="media/devtools-extension.png">

Content scripts play a role in passing messages between the panel and the SDK. To enable this communication between the panel and the SDK within webpages, appropriate APIs are used for each context. Communication between content script and the panel relies on Chrome's `port.postMessage` and `port.onMessage.addListener`, while communication between content script and the SDK relies on DOM's `window.postMessage` and `window.addEventListener` APIs.

The diagram below illustrates the flow when the devtools panel "requests data" from the SDK. The panel initiates a connection to the inspected window and requests messages. The content script then relays the received message from the panel to the SDK, and the SDK subsequently forwards the message back to the panel.

![Devtools Message Flow](media/devtools-message-flow.png)

### Devtools Panel Lifecycle

Let's examine the lifecycle of interaction between the devtools panel and the SDK in two scenarios:

| ![Devtools life cycle 1](media/devtools-lifecycle1.png) |  ![Devtools life cycle 2](media/devtools-lifecycle2.png)  |
| :-----------------------------------------------------: | :-------------------------------------------------------: |
|    When the devtools panel is opened after page load    | When the devtools panel is open, and a new page is loaded |

#### 1. When the Devtools Panel Is Opened After Page Load

1. Upon opening the panel, it establishes a connection with the currently inspected window.
   [tabs.connect()](https://developer.chrome.com/docs/extensions/develop/concepts/messaging#connect) creates a reusable channel (port) for long-term message passing between the panel and a content script.
2. The content script confirms the port connection using `chrome.runtime.onConnect`.
3. The panel, after establishing the port connection, sends a `devtools::connect` message to the SDK.
   The content script plays a role in relaying messages between the panel and the SDK.
4. The SDK, upon receiving the `devtools::connect` message, sends a `doc::available` message for **every** devtools-enabled document on the page, each carrying its own document key and the page's SDK version as `sdkVersion` (older SDKs omit it). The panel keeps the list, adopts the first one, and offers the rest in a selector. A document constructed later announces itself the same way. When `sdkVersion` is a later release than the extension, the panel shows a non-blocking notice; otherwise it shows none.
5. The panel sends a `devtools::subscribe` message naming the document key it wants. It watches one document at a time, so subscribing to another one stops the stream of the previous.
6. The SDK, upon receiving the `devtools::subscribe` message, initiates synchronization for the requested key. It sends a `doc::sync::full` message with all document information, and subsequently `doc::sync::partial` whenever the document changes.
   The SDK keeps at most 1,000 batches per document (`DefaultMaxRecordedBatches`). The batch past that restarts the recording from one baseline batch (`Document.toReplayBaselineBatch`: a snapshot of the root and presences, plus `StatusChanged(Attached)` with the actor and `Initialized` with the online peers when the document is attached), and the SDK sends a new `doc::sync::full` instead of the partial. `resetDevtoolsRecording` restarts the recording the same way.
   The panel applies only the appended batches while it follows the tail. It rebuilds the document from the start when the list is replaced, when the document or the presence filter changes, or when the slider moves back. A batch that throws leaves the document at the state before it, under a banner in History that names the change it stopped at.
7. Alongside those, the SDK sends `doc::notification::full` and then `doc::notification::partial` on a second channel. It carries the events that cannot be replayed — connection and sync status, auth errors, epoch mismatches, and discarded local changes — which the panel lists separately rather than feeding to the replay pipeline. The SDK keeps the latest 500 per document, and so does the panel. Every message on both channels carries `docKey`, and the panel drops anything that is not the document it is showing.
   The panel also drops a message whose shape it does not read: a replay entry must be a non-empty list of objects with a string `type`, and a notification needs a string `event.type`. A `doc::sync::full` with one malformed entry is dropped whole, since replaying a list with a gap would show a document the page never had.
   The SDK also sends `doc::checkpoint` — `{ docKey, clientSeq, serverSeq, since }` — after each full sync and whenever the checkpoint moves, so the panel can tell which local changes the server has acknowledged. `serverSeq` is a decimal string because it is a bigint. `since` is the index of the first recorded batch whose `clientSeq` comes from the current counter: a re-anchor or a restore from offline storage rewinds the counter, and the panel shows the batches before `since` as recorded before a re-anchor rather than comparing them. The message needs no protocol version: an older panel ignores a message it does not know, and against an older SDK the panel shows the sync state as unknown.
8. When the panel is closed, it is detected by the content script using `port.onDisconnect`, which then sends a `devtools::disconnect` message to the SDK.
9. The SDK, upon detecting the panel disconnection, stops synchronization.

#### 2. When the Devtools Panel Is Open, and a New Page Is Loaded

1. Upon reloading the page, the existing port connection of the panel is closed. Upon completion of the new page load (`chrome.tabs.onUpdated`), a new port connection is established.
2. The content script confirms the new port connection using `chrome.runtime.onConnect`.
3. The panel, after establishing the port connection, sends a `devtools::connect` message to the SDK.
   If yorkie-js-sdk is not ready at this point, no action is taken.
4. Subsequently, when yorkie-js-sdk creates a new document and executes `setupDevtools` (`packages/sdk/src/devtools/index.ts`), it sends a `refresh-devtools` message.
5. The panel, upon receiving the `refresh-devtools` message, sends `devtools::connect` message. The subsequent steps are identical to those in the first scenario (steps 1-4 to 1-9).

### Panel Architecture

The panel is a React app under `packages/devtools/src/devtools/`. `panel/index.tsx` mounts it inside an `ErrorBoundary`, and every pane reads shared state from contexts rather than from props:

- `contexts/YorkieSource.tsx` (`YorkieSourceProvider`) owns the port to the content script and everything it receives: the document list, the current document key, the SDK version, the replay batches with their presence-filtered copy, the notifications, and the replayed document. It validates each message before keeping it (step 7 above).
- `contexts/Timeline.tsx` (`TimelineProvider`, `useTimeline`) owns the position in History. It exposes the listed batches after the presence filter, the selected index, whether the selection follows the tail (`isLive`), the selected batch read once for every pane (`selectedChangeInfo`: its scope, its events with actor, change ID, message and operations, and the paths those operations touched), the replay failure, and the actions that move the selection (`select`, `stepBack`, `stepForward`, `first`, `goLive`, `setHidePresenceEvents`). It also runs the replay: it keeps the replayed document in a ref and calls `advanceReplay` (`replay.ts`), so following the tail applies only the appended batches. The pure selection and summary helpers live in `timeline.ts` (`selectAt`, `stepSelection`, `followList`, `summarizeEvents`, `touchedPaths`) and are tested without rendering.
- `contexts/Panes.tsx` (`PanesProvider`, `usePanes`) holds whether the History and Notifications panes are open. The state lives above the panes because the shell sizes History from it and the status bar opens Notifications when it reports a problem.
- `contexts/SelectedNode.tsx` and `contexts/SelectedPresence.tsx` hold the element and the client whose details are open in Document and Presence.
- `notifications.ts` reads notifications for display: `describeNotification` gives one a label, a severity (`error`, `warn`, `info` or `ok`), a summary and an optional next step, and `summarizeHealth` derives the connection, sync and problem counts the status bar shows.
- `theme.ts` sets `data-theme` on `<html>` to `light` or `dark`. DevTools' own theme (`chrome.devtools.panels.themeName`) wins, and the panel follows a switch through `setThemeChangeHandler` where Chrome offers it; outside DevTools the system color scheme decides. The bundle that runs `theme.ts` is deferred, so until it sets `data-theme`, `tokens.css` paints the frame from `prefers-color-scheme` to keep a dark DevTools from flashing a white panel.

The styles are plain CSS files that `panel/index.html` links in order: `tokens.css` (the type scale, sizes and the light and dark palettes, where every color is defined), `base.css` (shared primitives such as toolbars, rows, buttons and the focus ring), `shell.css` (the panel layout), and one file per pane (`history.css`, `document.css`, `presence.css`, `notifications.css`). The panel follows Chrome DevTools conventions — 12px UI text, 11px monospace values, 20px rows, 28px toolbars — and keeps Yorkie colors to the CRDT type badges.

The shell stacks the panes from top to bottom: the version notice and a status bar (connection, sync, peers, change count and a problem badge), History, a banner while a past change is selected, Document and Presence side by side, and Notifications. Below 640px wide, Document and Presence stack in one column.

### Recordings

`recording.ts` defines the file Export writes and Import reads, and `components/RecordingMenu.tsx` and `components/ImportBanner.tsx` put it in the shell. A recording is one JSON object: `{ format: 'yorkie-devtools-recording', version: 1, exportedAt, devtoolsVersion, sdkVersion?, docKey, events, notifications, checkpoint? }`, where `events` is the replay batches in order and `notifications` the Notifications records, as `YorkieSource.tsx` holds them. `useRecordingControl()` in `YorkieSource.tsx` hands the current lists to Export and swaps them for an imported file until `leaveImport`, so the panes read an import through the same contexts as a live page.

A `bigint` in an event is written as `{ "$yorkie.bigint": "<digits>" }`, and a document object that happens to have that shape is wrapped in `{ "$yorkie.literal": ... }`, so every value reads back as it was; the display encoding `"12n"` would collide with a string a user stored. Replay does not depend on it: the raw changes it applies are hex strings. `parseRecording` only calls `JSON.parse`, checks the header, refuses a higher `version` with a message to update the extension, and runs every batch and record through the guards the port uses (`isReplayEventList`, `isDocNotification`). It caps the file at 20 MB, 100,000 batches and 10,000 records. A format change that older builds can still read keeps `version: 1` and adds optional fields; one they cannot read bumps it.

## Open Problems

The operation list and the time travel feature that this document once listed as future work have both shipped. The SDK records the replayable document events in `setupDevtools` (`packages/sdk/src/devtools/index.ts`) and the panel accumulates them in `YorkieSource.tsx` (`packages/devtools/src/devtools/contexts/`). The History pane (`packages/devtools/src/devtools/tabs/History.tsx`) summarizes each change's operations, with the raw event under a disclosure, and drives the selection, and the panel replays the document at the selected point through `Document.applyDocEventsForReplay`, planned in `packages/devtools/src/devtools/replay.ts` and run from `TimelineProvider` (`packages/devtools/src/devtools/contexts/Timeline.tsx`). What remains:

- Replay events and notifications are held in memory, keyed by document key, and bounded: 1,000 replay batches and 500 notifications per document. The bound has costs. The slider cannot reach past the last restart, since everything before it is folded into the baseline. Presence-only batches count toward the cap, so a cursor-heavy page re-serializes the whole document every 1,000 batches even with no panel open. External storage such as IndexedDB would keep the full history.
- `isStatusRepeat` collapses a notification only against the most recent record of the same type, so the two `AuthError` streams it exists to suppress — one from the sync loop with `method: 'PushPull'`, one from the watch loop with `method: 'Watch'` — alternate past it and are all recorded.
- The version notice covers only an SDK newer than the extension. An older SDK gets no notice, and one that omits `sdkVersion` cannot be told apart from it. A `doc::sync::full` message without `events`, as an SDK from before the replay protocol sends, is still dropped silently in `YorkieSource.tsx`.
