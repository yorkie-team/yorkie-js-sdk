# Changelog

All notable changes to Yorkie JS SDK will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and Yorkie JS SDK adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [v0.7.34] - 2026-12-18

### Added

- Add `<yorkie-annotations>` to `@yorkie-js/widgets`: notes pinned to spots of a page, each a text, a sketch or both, with replies and resolve, by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1612.

### Changed

- A value set on an array element that was moved now lands where the element is, not where it was before the move, by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1606. The change is sent as an `add` plus a `remove`, so other clients receive those two operations in remote events instead of one `array-set`. Stored documents need no migration.
- The offline persistence guard has applied across the whole process on Node.js 24.5 and later since it shipped: Node 24.5 added the Web Locks API that `WebLocksSessionLock` uses. A second `Client` with the same API key and `key` and a `store` that attaches a document the first still holds fails with `ErrDocumentOpenElsewhere`, as a second browser tab does; earlier Node versions have no Web Locks and skip the guard. Detach or deactivate the first client, or pass a `sessionLock` of your own (for example a no-op in tests). The error message now says "another tab or another client of this process".

### Fixed

- Keep `Array` replicas converged when garbage collection runs during moves, sets, undo and redo by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1606. Clients no longer send positions that a peer may already have collected. While clients on v0.7.33 or earlier share a document, their own edits can still diverge as before. `Text` undo diverges less often, but is not fully fixed.
- Bring array elements back in their original order when several moves, sets and removals are undone one after another, and keep `getRoot()` in step with the document when an undo runs below a restored container, by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1606.
- Keep array edits made before `attach` applicable for other clients when the client is created with its own `key`, by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1606.
- Keep applying changes when a client types in a `Tree` element that another client removed at the same time, by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1607. The typed content was collected before its author had seen the removal, so the author's next edit beside it failed with `ErrChangeApplyFailed`.
- Read split text pieces back linked by their IDs when loading a snapshot, so an undo that brings collected text back places it where it was, by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1609.
- Stop sending a removal for an object key that is already deleted, by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1611. A peer that had collected the member failed on every later sync. Deleting a missing key no longer emits an event.
- Check project limit errors before the generic `ResourceExhausted` retry by @Beehtrix in https://github.com/yorkie-team/yorkie-js-sdk/pull/1608. `ErrTooManyAttachments` is now classified as not retryable, as `isRetryableError` already did; `attach` never retried it.

## [v0.7.33] - 2026-12-14

### Added

- Attach app-defined events to a change with `doc.update(updater, { message, events })` by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1599. A server that advertises the `change-events` capability delivers each event through the project's `DocumentChangeEvent` event webhook once it stores the change, and never stores or returns it; `doc.supportsChangeEvents()` tells whether the attached server does. Events are checked before the updater runs: at most 10 per change, a type of 1-64 characters matching `^[a-z0-9][a-z0-9._-]*$`, and a JSON payload of at most 4096 bytes (`ErrInvalidArgument`); a document that is not attached throws `ErrNotAttached`, and a server without the capability `ErrUnimplemented`. Undo and redo never re-send events, and a pending change keeps its events across offline persistence. Delivery is best effort: the capability is checked when the change is made, so if the server loses it before the push (a downgrade or a mixed cluster), the queued events are dropped silently. A string second argument is still the message. The server half is in yorkie-team/yorkie.
- Recover `@yorkie-js/react` providers from a transient activate or attach failure by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1595. `YorkieProvider` and `DocumentProvider` retry a retryable failure with backoff from 1 s to 30 s, cut short when the browser comes back online or the page becomes visible, and `retry()` is on `useYorkie()`, `useDocument()` and `useYorkieDoc()`. The SDK exports `isRetryableError(err)`, and `Client.activate()` retries once after refreshing the token on `ErrUnauthenticated`, as `attach` does. The provider now deactivates the client it created on unmount or an option change, after its children detach.

### Changed

- Keep the devtools panel fast on long sessions by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1592. The SDK bounds the replay recording at 1,000 batches by restarting from a baseline and keeps the latest 500 notifications; the panel applies only appended events while following the tail, reports a replay that stops, and notices when the page's SDK is newer than the extension.
- Make the devtools panel read like a DevTools panel by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1597: a readable History detail, labeled notifications with error badges and a status bar, a banner while viewing past state, an empty state that explains `enableDevtools`, and DevTools fonts and themes.
- Redraw the `<yorkie-presence>` Quiet icon and rim the remote cursor arrow by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1591, so both read at their real size on light and dark pages.

## [v0.7.32] - 2026-12-13

### Added

- Add a live `<yorkie-counter>` page-view widget by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1584. It shows a page's view count and how many people are reading it now, from the same script tag as `<yorkie-comments>` and with no backend. The widgets now share one core for the shell, theming, lazy connection, page lifecycle and status.
- Add a live `<yorkie-presence>` widget with cursors and fading ink by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1587. It shows who is on the page now as a strip of anonymous avatars; the opt-in `cursors` attribute shows other visitors' cursors over an area, with a Quiet toggle, and `ink` adds a Draw toggle whose strokes fade within about a second and a half and are never stored.
- Expose `serverSeq` and `epoch` on `RevisionSummary` by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1586. They locate the state a revision was taken at (yorkie-team/yorkie#2450 in yorkie v0.7.32), so a server can pass them to the Admin API `ListChanges` to list the changes made since. Both are `0n` from servers before v0.7.32, which means no anchor.

## [v0.7.31] - 2026-12-11

### Added

- Add `@yorkie-js/widgets` with a live `<yorkie-comments>` element by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1581. A static page adds a comment thread with reactions and a "reading now" count with one script tag, one element and a project's public API key, and no backend. Each page gets its own document keyed from its normalized URL (`document-key` overrides it), visitors are anonymous with a browser-local identity, and the SDK loads as a lazy chunk once the element scrolls into view. This is the first release of the package.

### Fixed

- Never anchor Array producers on elements seen removed by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1580. Append and `MoveLast` anchored on the tail slot even when it was a tombstone, so once every replica had seen the removal and a replica or the server collected that node, the next peer to apply the change failed with `child not found` (yorkie-team/yorkie#2443). Append and `MoveLast` now anchor on the last live element, by-ID anchors that are already removed resolve to the nearest live one, moves of a removed element and deletes of an already-removed element produce nothing, and the losing slot of a concurrent move takes the winning move as its `removedAt`. An append next to a removal that races a concurrent insert now lands before that insert. The wire format is unchanged, so old and new clients interoperate. The server half is yorkie-team/yorkie#2445 in yorkie v0.7.31.

## [v0.7.30] - 2026-12-08

### Fixed

- Retry attach once after refreshing an expired auth token by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1565. A long-lived client replaces its token only when a request is refused, so an idle client, or one whose device slept, used to fail its next attach with the 401 and leave the retry to the app; `@yorkie-js/react`'s `DocumentProvider` only recorded the error, and the document stayed unopened until a reload. `attach` now resends its RPC once under the new token. The injector's rejection and a second 401 are thrown as before. `detach`, `remove`, `sync` and `deactivate` still rethrow.
- Send the last local change before a keepalive deactivate by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1572. Since v0.7.27, a `detach({ keepalive: true })` called in the same turn as `deactivate({ keepalive: true })` was dropped without being sent, and `deactivate` alone never carried unpushed changes. Now, when a document holds operations the server has not acknowledged, `deactivate({ keepalive: true })` first detaches every attached document with `keepalive`, carrying them, and sends the deactivation once the detaches are answered, or after ten seconds at most; presence-only changes do not trigger this, a document whose last push the server refused is left to the deactivation, which detaches it server-side, and a client with an offline store is not flushed, since its store keeps the changes for the next attach. Local teardown still happens at once and does not confirm delivery: the keepalive requests are best effort, and a page that closes before then never sends the deactivation, which the server then makes after its deactivate threshold.

## [v0.7.29] - 2026-11-20

### Added

- Add a React chat example by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1557

### Fixed

- Read a presence value that is not JSON as its raw text by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1559. A Go app calling `SetJSON` with plain text, or a client speaking the RPC API directly, could store such a value, and parsing it threw out of the pull before the checkpoint advanced, so the document never synced again on any JS peer. Values are now decoded as JSON, else kept as text, which also matches the server's repair in yorkie v0.7.29 (yorkie-team/yorkie#2386).
- Skip every remote Increase that Go skips by @oyobbeb in https://github.com/yorkie-team/yorkie-js-sdk/pull/1525. A remote Increase whose value is not a primitive, or whose delta a plain counter refuses, now drops with a warning on the pull path instead of throwing and failing every pull of the document. Local updates, undo and redo still throw.
- Remove the unused `activeTab` permission from devtools by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1558, which the Chrome Web Store rejected the v0.7.28 submission for. The extension now requests no permissions.

## [v0.7.28] - 2026-11-16

### Changed

- Polish the example apps into one family by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1537. All 17 examples now share the yorkie.dev design system, say what to try, show loading and error states and name peers instead of showing raw IDs. Several broken examples are fixed along the way: tldraw no longer hangs on Loading under StrictMode, TodoMVC no longer deletes a todo you try to edit, CodeMirror draws remote cursors, and the presence rooms count who is online.

### Fixed

- Escape user keys in YSON's reserved marker namespace by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1545. A document whose data held a key such as `__yson_type` used to be parsed as a YSON marker, with no error; such keys are now escaped before the rewrite and restored after, so the document round-trips. A key named `__proto__` stays an own property, as `JSON.parse` leaves it.
- Keep simultaneous-cursors ink whole across peers by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1540, and draw the local cursor and ink straight from pointer events, with the pen and highlighter nibs on the pointer, in https://github.com/yorkie-team/yorkie-js-sdk/pull/1547 and https://github.com/yorkie-team/yorkie-js-sdk/pull/1548

## [v0.7.27] - 2026-11-10

### Fixed

- Keep a channel that is re-attached while an earlier detach of its key is still pending by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1527. Detaching a `Channel` and attaching a new `Channel` with the same key right away, as a reconnect or a route swap between two `<ChannelProvider>`s does, used to tear down the new channel when the old detach finished: it either never attached, or reported `isAttached()` while getting no heartbeat, Watch stream or broadcasts. A detach now tears down only the attachment it started from. `client.detach(channel)` through a `Channel` object that a newer `Channel` of the same key has replaced now throws `ErrNotAttached` instead of detaching the newer one, as the Go SDK does. `deactivate()` now also tears down an attachment that a same-key attach displaced, so its Watch stream and session lock no longer outlive the client.
- Settle `deactivate({ keepalive: true })` without waiting for the response by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1522. The client now tears down locally — status `Deactivated`, Watch streams cancelled, documents `Detached` — as soon as the request is sent, and drops a late response or error. A page that calls it in `pagehide` and then enters the back/forward cache never processes that response, so the returned Promise used to stay pending forever in Safari (and until restore in Chrome) while `isActive()` still reported `true`, making a following `activate()` return early and letting the late response deactivate the re-activated client. The default `deactivateOnUnload` path goes through the same code. In-flight document or queued channel attaches abandoned by teardown reject with `ErrClientNotActivated`; stale channel refresh responses and errors cannot mutate a replacement attachment or session. Watch cancellation also covers pending initialization, and late remove responses cannot mutate documents after teardown.
- Restore the full default export of `@yorkie-js/sdk` by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1520. `import yorkie from '@yorkie-js/sdk'` carries every runtime named export again — `yorkie.SyncMode`, `yorkie.DocEventType`, `yorkie.YorkieError` and the rest read `undefined` in v0.7.26 under Node (including `tsx` and SSR), webpack and esbuild. Vite and Rollup consumers, and `require`, gain those members rather than anyone losing any: the UMD, ES and Node entries now agree.
- Reject `styleByPath(path)` for a path that names no node by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1524. The single-path form used to style the parent when the path pointed one past its last child; it now throws, as it does for any other path with no node. A negative last path element, which every path-based API resolved one index early, is now rejected too. The range form of `styleByPath` is unchanged.

## [v0.7.26] - 2026-11-03

Known issue, fixed in the next release: the `exports` map below also shrank
the default export for everyone but Vite/Rollup. `import yorkie from
'@yorkie-js/sdk'` carries only the 14 members of the object literal in
`src/yorkie.ts`, where v0.7.25 handed Node, webpack and esbuild the whole
`module.exports`, so reading `yorkie.SyncMode` and other exports that are not
in that literal gives `undefined` (#1519). Import them by name —
`import yorkie, { SyncMode } from '@yorkie-js/sdk'` — which works on every
version.

This release requires a yorkie server that includes yorkie-team/yorkie#2310
(v0.7.26 or later). Finish rolling out the server first, and do not roll the
server back once clients of this SDK are connected: an older server drops the
removal ledger these clients rely on when it re-encodes a document. Clients
of earlier releases, and the iOS and Android SDKs, can still disagree with
this one when an undo meets a concurrent deletion of the same text, as they
do today. Clients of v0.7.25 or earlier can likewise disagree with this one
when an undo reverses a Tree style that both overwrote and added attributes
(#1503).

`@yorkie-js/sdk` and `@yorkie-js/react` now publish an `exports` map (#1431).
Deep imports such as `@yorkie-js/sdk/dist/...` no longer resolve, and bundlers
pick the ESM build. `@yorkie-js/react` now takes the SDK as a peer
dependency pinned to its own version, where it used to be a regular
dependency, so install `@yorkie-js/sdk` of the same version next to it. Its
UMD build no longer bundles the SDK either: a `<script>` page must load the
SDK UMD before the React one.

### Changed

- Keep syncing through a failed token refresh, backing off while it fails, by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1513. Deactivate the client when a token can never be refreshed.
- Expose an ESM entry via exports so Node named imports work by @TaeTaeJin in https://github.com/yorkie-team/yorkie-js-sdk/pull/1431
- Bump dependencies to fix 91 Dependabot security alerts by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1511

### Fixed

- Keep Text undo converging through GC with a smaller ledger protocol by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1514. A piece of text removed by two concurrent deletions that nobody undoes is no longer collected, and counts toward the document size this SDK checks against its limit.
- Keep attributes on the span a reversed insertion records by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1504
- Keep both halves of a combined Tree style on the wire by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1503
- Skip a remote change this SDK cannot apply, as Go does by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1502
- Keep a peer's presence when its watch stream unwatches by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1501

## [v0.7.25] - 2026-10-13

This release requires yorkie server v0.7.25 or later. Upgrade every server
node first, and do not roll the server back below v0.7.25 once clients of this
SDK are connected: a presence patch (#1477) stored by an older server is served
as an unspecified change, and every client fails the pulls that include it.

### Added

- Recover a document in place after the server refuses its writes by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1463
- Reconnect a Watch stream that goes silent past the server heartbeat by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1472
- Ask the server for Watch heartbeats at a chosen interval by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1483

### Changed

- Send presence as a patch when the server advertises presence-patch by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1477

### Fixed

- Re-issue pre-attach tickets to the client's actor on attach by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1449
- Drop a pull already in flight when switching to push-only by @easylogic in https://github.com/yorkie-team/yorkie-js-sdk/pull/1453
- Report a remote split where it landed, not where it was asked for by @easylogic in https://github.com/yorkie-team/yorkie-js-sdk/pull/1455
- Stop the split-sibling cascade at a sibling the editor saw alive by @easylogic in https://github.com/yorkie-team/yorkie-js-sdk/pull/1456
- Identify the local user with `getActorID()` in the examples by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1461
- Stop retrying a push the server will never accept by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1462
- Skip a Tree restore span with a text parent by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1475
- Refuse a merge that would move a node under itself by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1478
- Resolve the index before a text that follows an element by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1482

## [v0.7.24] - 2026-10-06

### Added

- Warn when offline persistence is used without a client key by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1402
- Report where Tree undo and redo landed in their OpInfo by @easylogic in https://github.com/yorkie-team/yorkie-js-sdk/pull/1421
- Let a document choose its undo/redo depth by @easylogic in https://github.com/yorkie-team/yorkie-js-sdk/pull/1424

### Changed

- Name the change and operation that cannot be applied by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1403
- Sync the protos with Go and harden crafted tree payloads by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1406
- Reject indexes that split a UTF-16 surrogate pair by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1447

### Fixed

- Order concurrent splits of one boundary by ticket by @easylogic in https://github.com/yorkie-team/yorkie-js-sdk/pull/1375
- Make docSize agree with a rebuild (issue #1383, part 3) by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1392
- Push local edits during IME composition in the PM binding by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1393
- Guard empty-text anchors and reset the clone on failed applies by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1394
- Fix clientSeq rewind, leaked sizeInGC record, tombstone removedAt by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1395
- Stop read-only viewers publishing selection presence in the PM binding by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1396
- Burn the lamport when a change's root pass throws by @yorkie-team-agent[bot] in https://github.com/yorkie-team/yorkie-js-sdk/pull/1397
- Fix losing ElementRHT values against tombstones by @Yeongeunn in https://github.com/yorkie-team/yorkie-js-sdk/pull/1398
- Drop snapshots in push-only mode but keep the push ack by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1401
- Port three tree convergence fixes from the Go SDK by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1404
- Port three GC correctness fixes from the Go SDK by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1405
- Keep a value the panel cannot render from blanking it by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1414
- Give a document key to the document that is attached by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1415
- Read a double without writing to the buffer it shares by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1422
- Re-point operations at the elements a redo split re-creates by @easylogic in https://github.com/yorkie-team/yorkie-js-sdk/pull/1426
- Read Text.normalizePos from the index tree instead of the chain by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1442

## [v0.7.23] - 2026-09-22

### Added

- Show non-replayable document events in devtools by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1347

### Changed

- Build the devtools extension in CI and gate its publish on release by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1344
- Refresh devtools dependencies and fix stale devtools docs by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1345

### Fixed

- Fix devtools panel state when a page has multiple documents by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1346
- Let YorkieProvider set the client key, which React made unreachable by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1357
- Stop splitByPath and mergeByPath from duplicating content by @easylogic in https://github.com/yorkie-team/yorkie-js-sdk/pull/1358
- Charge live only for the tree sizes it was actually holding by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1359
- Report a split's boundary growth to undo/redo reconciliation by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1360
- Give a split's copied tree attribute tombstone its own place in GC by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1363
- Recreate a restored node tombstoned, and carry a text attribute's removal flag by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1364
- Charge an attribute to live only while it is the live value by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1365
- Stop canStyle reading removal state, and charge a tombstone's style by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1368

## [v0.7.22] - 2026-09-17

### Changed

- Persist offline changes incrementally instead of re-snapshotting by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1354
- Bump dependencies to fix 79 Dependabot security alerts by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1348

### Fixed

- Validate the restore log against meta's counter, not its checkpoint by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1355
- Reject malformed YSON constructor argument lists by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1353
- Fix docSize accounting for elements removed before registration by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1350
- Anchor ElementRHT.set eviction on the occupant's positionedAt by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1343

## [v0.7.21] - 2026-09-13

### Fixed

- Keep a client syncing when a restore duplicates an element identity, and stop `arr[i] = x` from growing the document without bound by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1341

## [v0.7.20] - 2026-09-09

### Added

- Add offline local persistence (serialize, store, resume, multi-tab) by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1338

### Breaking Changes

- A client now has two ids, and the one a document reports is no longer the
  one `client.getID()` returns (part of #1338, with
  [yorkie-team/yorkie#1969](https://github.com/yorkie-team/yorkie/pull/1969)):
  - `client.getID()` is the per-session `clientId` used for RPC routing. It
    changes on every `activate()`.
  - `client.getActorID()` is the actor the server derives from the project and
    the client key (`ActivateClientResponse.actorId`), and it is what a
    document is stamped with. Every id inside a document is this actor:
    `doc.getPresences()[].clientID`, the `clientID` of a presence event, the
    author of a change, and the argument of `doc.getPresence(id)`.

  So `presence.clientID === client.getID()` is never true against a server of
  v0.7.20 or later. Against an older server `actorId` is empty and the SDK
  falls back to the session id, which makes the two ids match again and hides
  the break.

  To migrate, identify the local user with `client.getActorID()` instead of
  `client.getID()`, or skip the id and use `doc.getMyPresence()` /
  `doc.getPresences()`:

  ```js
  // Before
  const me = doc.getPresence(client.getID());
  const others = doc.getPresences().filter((p) => p.clientID !== client.getID());

  // After
  const me = doc.getMyPresence();
  const others = doc.getPresences().filter((p) => p.clientID !== client.getActorID());
  ```

  Note that the actor is stable only as long as the client key is. The key
  defaults to a random value per `Client`, so for most apps the actor still
  changes on every page load; it answers "is this presence mine", not "is this
  the same user as last time".

### Fixed

- Reject duplicate attach of the same key on one client by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1337

## [v0.7.19] - 2026-09-03

### Fixed

- Replace YSON regex preprocessor with a string-aware scanner by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1335

## [v0.7.18] - 2026-08-31

### Fixed

- Anchor RGATreeList.insert on the last node's position identity by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1332
- Recover style ranges collapsed by a merge at the from anchor by @Nahee-Park in https://github.com/yorkie-team/yorkie-js-sdk/pull/1329
- Relink insertion chain when restore recreates a purged fragment by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1328
- Reject integers outside the int64 range by @lemon0333 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1326

## [v0.7.17] - 2026-08-18

### Fixed

- Count a removed container's descendants in the GC total by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1322

## [v0.7.16] - 2026-08-15

### Fixed

- Keep a tree position resolvable when two nodes claim one ID by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1318
- Stamp merge-bound inserts and filter style-range interlopers by @Nahee-Park in https://github.com/yorkie-team/yorkie-js-sdk/pull/1317
- Stop undo and element splits from reusing a node's identity by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1319

## [v0.7.15] - 2026-08-13

### Fixed

- Make Tree restore split-aware for concurrent overlapping undo by @harrykim8672 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1315
- Wrap Int counter result in both increase branches by @hyunji1117 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1312

## [v0.7.14] - 2026-08-09

### Added

- Add identity-preserving restore for Tree undo/redo by @harrykim8672 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1297

### Fixed

- Recreate purged text runs in order on restore, not reversed by @harrykim8672 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1310
- Keep style ranges from crossing a concurrent merge anchor by @Nahee-Park in https://github.com/yorkie-team/yorkie-js-sdk/pull/1309
- Flatten chained merge to converge an anchored concurrent insert by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1305
- Move tombstones with merge to preserve tree RGA anchors by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1303
- Promote out-of-int32 integers to Long in Primitive by @gnujoow in https://github.com/yorkie-team/yorkie-js-sdk/pull/1291

## [v0.7.13] - 2026-07-23

### Added

- Identity-preserving restore for Text undo/redo by @harrykim8672 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1293

### Fixed

- Register GC pairs for pieces split off tombstoned nodes by @harrykim8672 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1292
- Prevent panic when splitLevel walks past the tree root by @ggyuchive in https://github.com/yorkie-team/yorkie-js-sdk/pull/1289

## [v0.7.12] - 2026-06-18

### Added

- Add disablePresence option for presence-free Documents by @raararaara in https://github.com/yorkie-team/yorkie-js-sdk/pull/1285
- Add deactivateOnUnload option to client by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/1284
- Expose document removal through the React SDK by @ggyuchive in https://github.com/yorkie-team/yorkie-js-sdk/pull/1283
- Add react-page-view-counter example and export useYorkie from React package by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/1276

## [v0.7.11] - 2026-06-01

### Added

- Expose disableGC attach option in React package by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1268

### Changed

- Introduce treelist to optimize random access in Array by @ggyuchive in https://github.com/yorkie-team/yorkie-js-sdk/pull/1269

### Fixed

- Stop accumulating per-Change VV under disableGC by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1270
- Skip bare position nodes in RGATreeList.getLast by @ggyuchive in https://github.com/yorkie-team/yorkie-js-sdk/pull/1272

## [v0.7.10] - 2026-05-27

### Added

- Add disableGC attach option by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1265

### Changed

- Channel lifecycle via RefreshChannel only by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/1258

### Fixed

- Silence post-success cleanup AbortError from connect-rpc unary calls by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/1263

## [v0.7.9] - 2026-05-14

### Added

- Add PeekChannel client + usePeekChannel React hook by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/1256

### Fixed

- Fix Polling channel subscriber notification, expose polling via React by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/1247

## [v0.7.8] - 2026-05-05

### Added

- Add SyncMode.Polling for Channel and Document by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1243

### Changed

- Drop isRealtime from core SDK, keep it as React-only prop by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1245
- Bump dependencies to fix 25 Dependabot security alerts by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1240

### Fixed

- Filter pre-tombstoned descendants in tree reverseOp by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1239
- Clear history after attach and make undo/redo no-op on empty stack by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1238
- Fix editByPath split-then-merge and cross-boundary merge undo by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1237

## [v0.7.7] - 2026-04-26

### Added

- Support splitLevel>=2 undo/redo with multi-client convergence by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1234
- Add DedupCounter parse support in YSON by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1232

### Fixed

- Port splitLevel>=2 convergence fixes from Go server by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1233

## [v0.7.6] - 2026-04-23

### Added

- Implement toJSON for Bytes and Date primitive types by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1225

### Changed

- Unify presence event emission with reconcilePresence by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1229
- Prevent race conditions between sync loop and detach/deactivate by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1228
- Copy attributes to split node in cloneElement by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1224

### Fixed

- Apply array-move-convergence with LWW position register by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1227
- Register LWW-losing element in GC set on Set conflict by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1226

## [v0.7.5] - 2026-04-20

### Added

- Add Counter dedup mode with HyperLogLog for UV measurement by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1215
- Enable splitLevel=1 concurrent tests and add split undo/redo by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1219
- Add undo/redo support for TreeStyleOperation by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1221
- Add content correctness tests for overlapping undo by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1222

### Changed

- Simplify Counter interface and replace long with bigint by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1216
- Switch default transport from gRPC-Web to Connect Protocol by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1218

## [v0.7.4] - 2026-04-11

### Added

- Use native Tree.Edit split/merge in ProseMirror binding by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1207

### Fixed

- Fix tree style divergence on concurrent split via End-token guard by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1211
- Mirror tree merge snapshot encoding fix from Go SDK by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1210
- Fix SplitElement divergence on concurrent split inside merge range by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1206
- Fix split + delete divergence and splitElement tombstone handling by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1205
- Fix multi-level split + merge divergence via mergedFrom by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1204
- Fix split sibling convergence via position forwarding by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1203
- Fix convergence bugs in concurrent tree merge/split by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1202

## [v0.7.3] - 2026-04-02

### Added

- Add range-based styleByPath and removeStyleByPath for Tree by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1198
- Add epoch mismatch event for compaction recovery by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1193
- Export Tree, Text and Counter from @yorkie-js/react package by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1190

## [v0.7.2] - 2026-03-20

### Fixed

- Fix ElementRHT.set() producing duplicate ownKeys on timestamp reversal by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1188

## [v0.7.1] - 2026-03-19

### Added

- Add tree-level schema validation and ProseMirror example by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1181

### Fixed

- Retain peer presence across watch stream reconnections by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1186

## [v0.7.0] - 2026-03-05

### Added

- Add undo/redo support for Tree.Edit operations (Phase 1) by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1176

### Fixed

- Fix Korean IME composition breakage by pausing sync during composition by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1179

## [v0.6.49] - 2026-02-23

### Added

- Add remote selection range display and vanilla-prosemirror example by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1166
- Add fine-grained IME composition guard to prosemirror binding by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1167
- Add undo/redo support for Text.Style operations by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1174
- Add multi-user undo/redo support to vanilla-quill example by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1175
- Add useRevisions hook to @yorkie-js/react for revision API by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1177

### Changed

- Return unwrapped primitive values from Array iterator by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1178

### Fixed

- Fix remote cursor jumping to next line via intra-block diffing by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1168
- Fix cursor jump caused by text node fragmentation in downstream sync by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1169
- Fix remote cursor not updating on local edits in prosemirror binding by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1170
- Fix cursor focus jumping between editors on Safari by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1171
- Fix duplicate list items in nested block sync by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1173

## [v0.6.48] - 2026-02-11

### Added

- Add @yorkie-js/prosemirror package with ProseMirror-Yorkie Tree bindings by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1163

### Changed

- Replace WatchDocument and WatchChannel with unified Watch RPC by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1161
- Extract shared watch stream lifecycle into runWatchStream helper by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1160

### Fixed

- Remove --backend-disable-webhook-validation from docker-compose by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1162

## [v0.6.47] - 2026-02-06

### Changed

- Refactor channel terminology from presence to session by @emplam27 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1154

### Fixed

- Add backend-disable-webhook-validation to CI by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1155
- Add NEXT_PUBLIC_BASE_PATH to production environment variables by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1158

## [v0.6.44] - 2026-01-19

### Fixed

- Fix SplayTree Find semantics for CRDT Array by @ggyuchive in https://github.com/yorkie-team/yorkie-js-sdk/pull/1150

## [v0.6.43] - 2026-01-13

### Changed

- Refactor room management with categories by @emplam27 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1145

## [v0.6.42] - 2025-12-19

### Changed

- Rename presence_count to session_count by @emplam27 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1142

## [v0.6.41] - 2025-12-09

### Added

- Enhance YSON parsing with generic type support by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1137
- Implement YSON module with parser and types by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1135
- Add GetRevision for retrieving specific revisions by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1133
- Implement reverse EditOperation for Text by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/1126

### Changed

- Bump up libs to the latest version by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1132

## [v0.6.40] - 2025-12-02

### Added

- Implement revision management by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1127

## [v0.6.39] - 2025-11-27

### Changed

- Add enableDevtools option to useYorkieDoc by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1120

### Fixed

- Fix various issues that occur in examples by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1117
- Handle selection changes on mouse release in Quill by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1118
- Insert images in Quill editor with user attribution by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1119
- Prevent minus retains of delta operations in Quill by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1121
- Fix local range calculation in delta for Quill by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1122
- Prevent selection updates during IME input in Quill by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1123
- Use deleteByID instead of filter for todo deletion in react-todomvc by @raararaara in https://github.com/yorkie-team/yorkie-js-sdk/pull/1124

## [v0.6.38] - 2025-11-14

### Changed

- Bump up Quill to v2 by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1115

### Fixed

- Fix unexpected styles when refreshing Quill by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1112
- Fix code-block escape in Quill by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1113

## [v0.6.37] - 2025-11-11

### Added

- Add rpcAddr to options in ReactTodoMVC by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1106
- Add document key retrieval to use query string by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1108
- Refine channel shard key and add GetChannels API example by @emplam27 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1109

### Fixed

- Add cancel watch stream test by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1105
- Fix nil pointer dereference in LLRB Floor function by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1107

## [v0.6.36] - 2025-11-06

### Added

- Add PresenceProvider and related hooks by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1099

### Changed

- Replace lodash to es-toolkit for bundle size reduction by @witch-factory in https://github.com/yorkie-team/yorkie-js-sdk/pull/1101
- Refactor broadcast handling in Presence by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1102
- Rename Presence to Channel by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1103

## [v0.6.35] - 2025-10-30

### Added

- Enhance presence with manual and realtime sync by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1096

### Fixed

- Fix removedAt timestamp handling for text deletions by @emplam27 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1094
- Fix removedAt timestamp handling in tree deletions by @emplam27 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1097
- Fix missing Tombstone nodes during ElementRHT encoding by @raararaara in https://github.com/yorkie-team/yorkie-js-sdk/pull/1098

## [v0.6.34] - 2025-10-24

### Added

- Add real-time presence tracking @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1091

## [v0.6.29] - 2025-09-05

### Changed

- Ensure LWW concurrent deletions collapse to single tombstone timestamp by @PlusUltraCode in https://github.com/yorkie-team/yorkie-js-sdk/pull/1083
- Rename OperationInfo to OpInfo across the codebase by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1084
- Refactor JSON element types and streamline document core by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1085

### Fixed

- Fix garbage size accounting for Text nodes by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1086

## [v0.6.28] - 2025-09-02

### Added

- Add getOthersPresences and synchronous deactivation by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1081

## [v0.6.27] - 2025-08-29

### Added

- Support undo for move/set by fixing collisions by @KMSstudio in https://github.com/yorkie-team/yorkie-js-sdk/pull/1059

### Changed

- Remove optional methods from JSONArray/JSONObject by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1076

### Fixed

- Fix attachment constructor argument typo by @witch-factory in https://github.com/yorkie-team/yorkie-js-sdk/pull/1073

## [v0.6.26] - 2025-08-20

### Added

- Add edit name feature in Profile Stack by @saemileee in https://github.com/yorkie-team/yorkie-js-sdk/pull/1063
- Enhance drawing tools and smoothing pipeline by @echae22 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1069

### Changed

- Normalize error in validation functions to lowercase by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1064
- Simplify examples by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1067

### Fixed

- Reset online clients on attachment cancellation by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1066
- Fix removedAt timestamp handling in text deletions by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1071

## [v0.6.25] - 2025-08-12

- Prevent watch stream creation after cancellation by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1056
- Modernize and align with React TodoMVC by @witch-factory in https://github.com/yorkie-team/yorkie-js-sdk/pull/1057
- Connect tldraw undo/redo to History API by @KMSstudio in https://github.com/yorkie-team/yorkie-js-sdk/pull/1060
- Fix incorrect deletion of compacted documents by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1061

## [v0.6.24] - 2025-08-06

### Added

- Support `array[idx] = val` via Proxy.set trap by @KMSstudio in https://github.com/yorkie-team/yorkie-js-sdk/pull/1041
- Add selector-based context system to reduce re-renders by @jaesoekjjang in https://github.com/yorkie-team/yorkie-js-sdk/pull/1031

### Changed

- Migrate to ESLint 9.x flat config across monorepo by @witch-factory in https://github.com/yorkie-team/yorkie-js-sdk/pull/1045

### Fixed

- Prevent document attachment before component mount by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1050
- Fix race condition between detach and syncLoop by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1051
- Prevent watch stream re-creation after detachment by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1052
- Prevent event loss by ensuring sync loop resumes after reconnect by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1054

## [0.6.23] - 2025-08-01

### Fixed

- Cleanup ESLint packages/react by @jaesoekjjang in https://github.com/yorkie-team/yorkie-js-sdk/pull/1027
- Remove deprecated SelectOperation by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1038
- Resolve convergence issues in Array.Move and Array.Set by @emplam27 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1037

## [0.6.22] - 2025-07-28

### Changed

- Change VersionVector actorID encoding from hex to base64 by @mnnseong in https://github.com/yorkie-team/yorkie-js-sdk/pull/1030

### Fixed

- Fix eslint cleanup SDK by @pengooseDev https://github.com/yorkie-team/yorkie-js-sdk/pull/1023

## [0.6.21] - 2025-07-25

### Added

- Add nextjs-quill example using Yorkie and Quill v2 by @miinhho in https://github.com/yorkie-team/yorkie-js-sdk/pull/1032
- Support for object, array and enum in ruleset builder by @sigmaith in https://github.com/yorkie-team/yorkie-js-sdk/pull/1025

### Changed

- Migrate vanilla-quill example dependency to Quill v2 by @miinhho in https://github.com/yorkie-team/yorkie-js-sdk/pull/1034

## [0.6.20] - 2025-07-17

### Added

- Support Undo/Redo for array.add and array.remove by @KMSstudio in https://github.com/yorkie-team/yorkie-js-sdk/pull/1014

### Fixed

- Update CONTRIBUTING.md to use `pnpm i` by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1012
- Update deprecated pprof flag by @pengooseDev in https://github.com/yorkie-team/yorkie-js-sdk/pull/1020
- Change schema tests to use assert.include by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1024
- Fix typo in MaxDelimiter constant name by @jaesoekjjang in https://github.com/yorkie-team/yorkie-js-sdk/pull/1022

## [0.6.18] - 2025-07-01

### Added

- Add schema support by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/1010

### Changed

- Replace example project by @hackerwins in #f1c4dc9

## [0.6.15] - 2025-06-09

### Changed

- Improve Shard Key for Client Requests to Prevent Load Skew by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/1003

### Fixed

- Update eslint-plugin-jsdoc to support Node.js version>=20 by @witch-factory in https://github.com/yorkie-team/yorkie-js-sdk/pull/1001
- Remove obsolete version field from docker-compose.yml by @witch-factory in https://github.com/yorkie-team/yorkie-js-sdk/pull/1005

## [0.6.14] - 2025-06-02

### Fixed

- Remove recursion in registerElement to avoid duplicate registrations by @raararaara in https://github.com/yorkie-team/yorkie-js-sdk/pull/995
- Fix non-deterministic test caused by realtime mode by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/997

## [0.6.13] - 2025-05-27

### Added

- Introduce size limit for documents by @raararaara in https://github.com/yorkie-team/yorkie-js-sdk/pull/992

### Changed

- Update SnapshotThreshold to 500 by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/993

## [0.6.12] - 2025-05-16

### Changed

- Remove logical clock from presence-only changes by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/990

## [0.6.10] - 2025-05-09

### Removed

- Remove deprecated MinSyncedTicket and MaxCreatedAtMapByActor by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/969

## [0.6.9] - 2025-04-30

### Added

- Implement Split, Merge in json layer of Tree by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/982

### Fixed

- Update dependencies in ProseMirror by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/986

## [0.6.8] - 2025-04-28

### Added

- Add size tracking to CRDT by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/981
- Add document to DocumentContext by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/983

### Fixed

- Update client initialization to use rpcAddr option in examples by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/979
- Apply HMR in dev mode by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/984

## [0.6.7] - 2025-04-17

### Added

- Add beforeunload deactivation handler directly to Client by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/977

### Changed

- Refactor client initialization to use options for rpcAddr by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/975

### Fixed

- Add missing user agent to @yorkie-js/react by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/976

## [0.6.6] - 2025-04-07

### Added

- Add schema package with initial configuration by @hackerwins https://github.com/yorkie-team/yorkie-js-sdk/pull/968

### Changed

- Support StrictMode in React Standalone Mode by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/970

### Removed

- Remove create-yorkie-app package by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/967

## [0.6.5] - 2025-03-28

### Added

- Add nextjs-todolist example by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/964
- Add connection status hook in React Binder by @emplam27 in https://github.com/yorkie-team/yorkie-js-sdk/pull/960
- Add react-document-limit example by @emplam27 in https://github.com/yorkie-team/yorkie-js-sdk/pull/958
- Add vanilla-document-limit example by @emplam27 in https://github.com/yorkie-team/yorkie-js-sdk/pull/957

### Fixed

- Use useRef for client instance management in StrictMode by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/963
- Add missing initial presence in Yorkie React by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/959

## [0.6.3] - 2025-03-19

### Added

- Handle Attachment Limit per Document by @emplam27 in https://github.com/yorkie-team/yorkie-js-sdk/pull/955
- Add react-flow example by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/954

## [0.6.2] - 2025-03-14

### Added

- Handle Subscription limit per Document by @emplam27 in https://github.com/yorkie-team/yorkie-js-sdk/pull/952

## [0.6.1] - 2025-03-06

### Added

- Add @yorkie-js/react package with hooks for SDK integration by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/945
- Add YorkieProvider, DocumentProvider and suspense hooks by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/946
- Add keepalive option when detaching a document by @emplam27 in https://github.com/yorkie-team/yorkie-js-sdk/pull/948

### Changed

- Refactor package names to include scope by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/944
- Refactor import paths to use '@yorkie-js/sdk' by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/947
- Support React 18 and guard hasDocument check by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/950

## [0.6.0] - 2025-02-17

### Added

- Add metadata to Client for MAU tracking by @emplam27 in https://github.com/yorkie-team/yorkie-js-sdk/pull/942

### Changed

- Update github actions version by @DongjaJ in https://github.com/yorkie-team/yorkie-js-sdk/pull/936

### Fixed

- Fix type errors in devtools package by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/938

## [0.5.7] - 2024-12-11

### Changed

- Replace maxCreatedAtMap with version vector for causal-concurrent operations by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/932

### Fixed

- Enhance webhook tests and error handling for authentication by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/930
- Preserve Detached Client's Lamport in Version Vector by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/931
- Improve Version Vector Handling for Legacy SDK and Snapshots by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/933

## [0.5.6] - 2024-11-22

### Added

- Add keepalive option in client.deactivate by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/928

### Fixed

- Improve GC for deactivated client's nodes by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/926

## [0.5.5] - 2024-11-07

### Added

- Add dynamic token refresh and authentication error handling by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/911

### Fixed

- Fix tests for event batch publisher implementation by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/924
- Modify Snapshot Event to publish updated local changes by @devleejb in https://github.com/yorkie-team/yorkie-js-sdk/pull/923

## [0.5.4] - 2024-10-28

### Added

- Implement `InitialRoot` option for Document attachment by @raararaara in https://github.com/yorkie-team/yorkie-js-sdk/pull/913
- Add doc.getStats for debugging purpose by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/920

### Fixed

- Export VersionVector by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/917

## [0.5.3] - 2024-10-23

### Changed

- Introducing version vector to solve GC problem by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/899

## [0.5.2] - 2024-10-22

### Changed

- Update target to ES2020 and replace Long with bigint by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/912

## [0.5.1] - 2024-10-15

### Added

- Add configurable retry mechanism to broadcast interface by @gwbaik9717 in https://github.com/yorkie-team/yorkie-js-sdk/pull/901

### Changed

- Ensure `find` and `indexOf` perform splay by @m4ushold in https://github.com/yorkie-team/yorkie-js-sdk/pull/904
- Restrict presence object type to JSON serializable values by @gwbaik9717 in https://github.com/yorkie-team/yorkie-js-sdk/pull/898

### Fixed

- Automate Linting with Husky and lint-staged to Prevent CI Failures by @gwbaik9717 in https://github.com/yorkie-team/yorkie-js-sdk/pull/896

## [0.5.0] - 2024-09-05

### Added

- Introduce broadcast API for event sharing by @gwbaik9717 in https://github.com/yorkie-team/yorkie-js-sdk/pull/884

### Fixed

- Update npm-publish command for sdk by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/886
- Update MAINTAINING.md by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/887
- Lock version of `@codemirror/view` to prevent potential issues with Korean character input by @devleejb in https://github.com/yorkie-team/yorkie-js-sdk/pull/890

## [0.4.31] - 2024-08-22

### Changed

- Update example version to v0.4.28 by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/877
- Unify error throwing methods by @gwbaik9717 https://github.com/yorkie-team/yorkie-js-sdk/pull/878
- Update docker compose command to V2 by @kokodak in https://github.com/yorkie-team/yorkie-js-sdk/pull/879
- Introduce monorepo to manage packages using pnpm @gwbaik9717 https://github.com/yorkie-team/yorkie-js-sdk/pull/880

## [0.4.28] - 2024-07-25

### Added

- Improve performance for creating crdt.TreeNode by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/875
- Add Root-Only Filter Feature in History Tab by @gwbaik9717 in https://github.com/yorkie-team/yorkie-js-sdk/pull/872

### Changed

- Update example version to v0.4.27 by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/870
- Adjust Default LogLevel to Warn by @gwbaik9717 in https://github.com/yorkie-team/yorkie-js-sdk/pull/871

## [0.4.27] - 2024-07-11

### Changed

- Add taskQueue to handle each request one by one by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/862

### Removed

- Remove Custom JSDOM by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/864
- Remove vitest-environment-custom-jsdom from dependencies by @blurfx in https://github.com/yorkie-team/yorkie-js-sdk/pull/866
- Remove jsdom from dependencies by @blurfx in https://github.com/yorkie-team/yorkie-js-sdk/pull/867

### Fixed

- Handle retry for syncLoop and watchLoop by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/863
- Handle ErrClientNotActivated and ErrClientNotFound by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/865
- Handle local changes correctly when receiving snapshot by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/868

## [0.4.26] - 2024-07-04

### Changed

- Update example version to v0.4.25 by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/858

### Fixed

- Remove node from indexes during GC by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/860

## [0.4.25] - 2024-07-03

### Added

- Add `doc.subscribe('status', callback)` function by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/828

### Changed

- Use module import style for Protobuf by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/853
- Remove reattach test code by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/855

## [0.4.24] - 2024-06-14

### Added

- Show removed node in devtools by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/835

## [0.4.23] - 2024-06-07

### Changed

- Update examples version to v0.4.22 by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/845

### Fixed

- Fix miscalculation of tree size in concurrent editing by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/846

## [0.4.22] - 2024-06-04

### Added

- Add RHTNode removal to converter for consistency by @raararaara in https://github.com/yorkie-team/yorkie-js-sdk/pull/842

### Changed

- Update examples version to v0.4.21 by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/840
- Simplify type checking for style attributes in TreeStyleOpInfo by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/841

### Fixed

- Add conditional checks for `window` object by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/839

## [0.4.21] - 2024-06-03

### Changed

- Update example version to v0.4.20 by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/822
- Remove skip from style-style-test by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/829
- Include all nodes in tree.toJSInfoForTest by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/832
- Add ServerSeq into ChangeInfo by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/833

### Fixed

- Prevent remote-change events in RealtimeSyncOff mode by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/824
- Fix invalid error message in CRDTTreePos by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/830
- Fix incorrect tree snapshot encoding/decoding by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/836
- Fix incorrect indexes in TreeChange by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/837

## [0.4.20] - 2024-05-24

### Added

- Implement RHT.GC by @raararaara in https://github.com/yorkie-team/yorkie-js-sdk/pull/815

### Changed

- Update examples version to v0.4.19 by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/812
- Enhance type inference in Document.subscribe by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/814
- Apply GCPair to TreeNode, TextNode by @raararaara in https://github.com/yorkie-team/yorkie-js-sdk/pull/819

### Fixed

- Handle Tree.toXML to return proper XML string by @raararaara in https://github.com/yorkie-team/yorkie-js-sdk/pull/805
- Avoid unnecessary syncs in push-only syncmode by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/818

## [0.4.19] - 2024-05-10

### Added

- Add Tree concurrency tests by @justiceHui, @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/792

### Changed

- Update examples version to v0.4.18 by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/785
- Remove Client.subscribe by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/789
- Replace `benchmark.js` with `vitest bench` by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/793
- Replace webpack with vite by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/795
- Reset online clients when stream is disconnected by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/796
- Replace TSDoc with TypeDoc by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/800
- Add vite-plugin-dts to build yorkie-js-sdk.d.ts by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/801

### Fixed

- Export OpSource by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/786
- Add window type condition for using devtools by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/787
- Update GitHub Action workflow for create-yorkie-app by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/790
- Handle exception for the client without proper presence value in example by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/798
- Handle concurrent editing and styling in Tree by @raararaara in https://github.com/yorkie-team/yorkie-js-sdk/pull/803
- Fix invalid tree style changes by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/804
- Fix gc for multiple nodes in text and tree type by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/806

## [0.4.18] - 2024-04-23

### Added

- Add history tab and enhance visualization features to devtools by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/760

## [0.4.17] - 2024-04-19

### Added

- Add RealtimeSyncOff and refactor interface of SyncMode by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/772

### Fixed

- Fix issue of incorrect display of remote selection in Quill example by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/769
- Reverse TreeChanges when Deleting in Tree by @raararaara in https://github.com/yorkie-team/yorkie-js-sdk/pull/774
- Remove unnecessary stubs from the test code by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/776
- Provide CODECOV_TOKEN to codecov-action by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/777
- Fix issue of referencing process object on browser by @blurfx in https://github.com/yorkie-team/yorkie-js-sdk/pull/778

## [0.4.16] - 2024-03-29

### Added

- Implement Protocol Changes for Tree.RemoveStyle by @raararaara in https://github.com/yorkie-team/yorkie-js-sdk/pull/755

## [0.4.15] - 2024-03-11

### Added

- Implement Tree.RemoveStyle by @raararaara in https://github.com/yorkie-team/yorkie-js-sdk/pull/745

### Changed

- Change actorID to be non-optional by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/747

### Fixed

- Fix invalid sync when editing multiple cursors in CodeMirror6 by @devleejb in https://github.com/yorkie-team/yorkie-js-sdk/pull/743
- Fix incorrect index returned when using posRangeToIndexRange by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/742
- Fix incorrect calculation in `indexTree.treePosToPath` operation by @raararaara in https://github.com/yorkie-team/yorkie-js-sdk/pull/751
- Fix errors when editing Tree due to missing insPrevID in CRDTTree by @raararaara in https://github.com/yorkie-team/yorkie-js-sdk/pull/756
- Prevent remote-change events from occurring in push-only mode by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/759

## [0.4.14] - 2024-01-29

### Added

- Export LogLevel and setLogLevel @devleejb in https://github.com/yorkie-team/yorkie-js-sdk/pull/737
- Add design document for devtools extension by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/735

### Fixed

- Follow up work after devtools mvp by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/734
- Fix invalid TreeChanges in concurrent Tree.Style by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/738
- Restore interface changes due to server DB sharding by @sejongk https://github.com/yorkie-team/yorkie-js-sdk/pull/740

## [0.4.13] - 2024-01-19

### Added

- Implement devtools chrome extension by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/717

### Changed

- Reflect interface changes of server DB sharding by @sejongk in https://github.com/yorkie-team/yorkie-js-sdk/pull/726
- Complement concurrent editing test cases in Tree by @sejongk in https://github.com/yorkie-team/yorkie-js-sdk/pull/721
- Export devtools type by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/730
- Update examples version to v0.4.12 by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/722

### Fixed

- Fix multiple versions of prosemirror-model were loaded by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/728
- Fix invalid tree conversion by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/719

## [0.4.12] - 2024-01-05

### Added

- Add concurrent editing test cases in Tree by @sejongk in https://github.com/yorkie-team/yorkie-js-sdk/pull/710

### Fixed

- Generate correct TreeChange in concurrent edits by @sejongk in https://github.com/yorkie-team/yorkie-js-sdk/pull/712
- Add forced sync when switching to realtime mode by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/713
- Fix `getGarbageLen` to retrun correct size by @devleejb in https://github.com/yorkie-team/yorkie-js-sdk/pull/714
- Prevent deregisterElement from deregistering twice in nested object by @justiceHui in https://github.com/yorkie-team/yorkie-js-sdk/pull/716

## [0.4.11] - 2023-12-18

### Added

- Address duplicate node IDs in Tree.Split by @sejongk, @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/707
- Add test filtering and log printing guide to CONTRIBUTING.md by @sejongk in https://github.com/yorkie-team/yorkie-js-sdk/pull/708
- Support concurrent insertion and splitting in Tree by @sejongk in https://github.com/yorkie-team/yorkie-js-sdk/pull/709

### Changed

- Migrate RPC to ConnectRPC by @krapie, @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/698

## [0.4.10] - 2023-12-04

### Added

- Add create-yorkie-app by @se030, @blurfx in https://github.com/yorkie-team/yorkie-js-sdk/pull/690
- Implement splitLevel of Tree.Edit by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/704
- Add `removeIfNotAttached` to `client.detach()` options by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/703

### Fixed

- Fix reading wrong .env path by @blurfx in https://github.com/yorkie-team/yorkie-js-sdk/pull/694
- Handle escape string for strings containing quotes by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/700
- Correct typos in the installation command on README.md in the example by @ymw0407 in https://github.com/yorkie-team/yorkie-js-sdk/pull/702

## [0.4.9] - 2023-11-25

### Added

- Implement merge elements in `Tree.Edit` by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/681
- Add README and thumbnail on example 'simultaneous-cursors'by @banma1234 in https://github.com/yorkie-team/yorkie-js-sdk/pull/683
- Support Undo/Redo for object.set and object.remove operations by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/658

### Changed

- Refactor ProseMirror example and Tree codes by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/686
- Enhance Set and Add for representing nested elements by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/691

### Fixed

- Add missing `removedAt` during Primitive deepcopy by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/692
- Prevent empty ops are applied during undo/redo by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/687

## [0.4.8] - 2023-11-01

### Changed

- Replace karma with vitest by @blurfx, @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/665
- Remove vitest single thread config by @blurfx in https://github.com/yorkie-team/yorkie-js-sdk/pull/667
- Publish npm package with provenance by @jongwooo in https://github.com/yorkie-team/yorkie-js-sdk/pull/669
- Update examples version to v0.4.7 by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/671
- Update nextjs-scheduler to export static files by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/672
- Bump browserify-sign from 4.2.1 to 4.2.2 by @dependabot in https://github.com/yorkie-team/yorkie-js-sdk/pull/678
- Bump @babel/traverse from 7.22.11 to 7.23.2 by @dependabot in https://github.com/yorkie-team/yorkie-js-sdk/pull/670

### Removed

- Remove redundant types from tree by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/666

### Fixed

- Fix missing collection of removed elements from the root by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/676
- Add more GC tests to reflect current server modifications by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/677
- Fit Next.js example style to the yorkie homepage by @blurfx in https://github.com/yorkie-team/yorkie-js-sdk/pull/675
- Disable jekyll on github actions by @blurfx in https://github.com/yorkie-team/yorkie-js-sdk/pull/674

## [0.4.7] - 2023-10-06

### Added

- Introduce basic architecture to support undo and redo by @hyemmie, @chacha912 and @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/650
- Add Text devtool to CodeMirror example by @chacha912 and @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/646
- Add DisableGC option to document by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/644
- Add toJS to return TreeNode of Tree by @JOOHOJANG and @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/639
- Add Tree.Edit benchmark and improve performance by @JOOHOJANG and @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/641
- Add simultaneous cursors example and Update examples to v0.4.6 by @YoonKiJin and @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/581
- Add nextjs-scheduler example by @banma1234 and @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/637

### Changed

- Improve tldraw example performance by @devleejb in https://github.com/yorkie-team/yorkie-js-sdk/pull/640
- Drop node 16 support by @blurfx in https://github.com/yorkie-team/yorkie-js-sdk/pull/653
- Strip internals from package d.ts files by @mojosoeun in https://github.com/yorkie-team/yorkie-js-sdk/pull/596
- Disable realtime sync in GC test (#656) by @sejongk and @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/656

### Removed

- Remove unused trie by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/651
- Remove SelectOpInfo by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/636

### Fixed

- Support concurrent formatting of Text by @MoonGyu1 in https://github.com/yorkie-team/yorkie-js-sdk/pull/642
- Recover istanbul-instrumenter-loader to use debugger by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/659
- Recover Select to prevent unsupported operation by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/634

## [0.4.6] - 2023-08-25

### Added

- Build error on node 18+ by @blurfx in https://github.com/yorkie-team/yorkie-js-sdk/pull/584
- Add .nvmrc to specify Node version to LTS by @kutta97 in https://github.com/yorkie-team/yorkie-js-sdk/pull/586
- Add client deactivation before unmount by @degurii in https://github.com/yorkie-team/yorkie-js-sdk/pull/595
- Add `presence.get()` to get presence value in doc.update() by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/600
- Add test for concurrent rich-text editing in the Peritext example by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/610
- Concurrent case handling for Yorkie.tree by @ehuas in https://github.com/yorkie-team/yorkie-js-sdk/pull/611
- Support multi-level and parital element selection by @sejongk in https://github.com/yorkie-team/yorkie-js-sdk/pull/631

### Changed

- Move "Building & Testing" Guide to CONTRIBUTING.md by @g2hhh2ee in https://github.com/yorkie-team/yorkie-js-sdk/pull/589
- Define more specific condition to check whether the input is opened by @su-ram in https://github.com/yorkie-team/yorkie-js-sdk/pull/597
- Clean up methods related to presence by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/599
- Refactor presence event code in examples by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/614
- Change TreeNode to have IDs instead of insPrev, insNext by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/627
- Remove select operation from text by @blurfx in https://github.com/yorkie-team/yorkie-js-sdk/pull/622
- Fix invalid path of style changes by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/632

### Removed

### Fixed

- Fix `pathToTreePos` TC by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/571
- Fix GC to remove all removed nodes by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/568
- Expose pathToIndex API by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/567
- Fix react-tldraw readme typo by @blurfx in https://github.com/yorkie-team/yorkie-js-sdk/pull/598
- Fix event-related tests to be deterministic by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/602
- Fix high and critical vulnerabilities by @mojosoeun in https://github.com/yorkie-team/yorkie-js-sdk/pull/630

## [0.4.5] - 2023-07-20

### Added

- Move Presence from Client to Document by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/574
- Tree edit update by @ehuas in https://github.com/yorkie-team/yorkie-js-sdk/pull/576

### Changed

- Replace selection with presence by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/578
- Bump word-wrap from 1.2.3 to 1.2.4 by @dependabot in https://github.com/yorkie-team/yorkie-js-sdk/pull/575
- Bump up protobuf by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/570
- Prevent usage of `.` in JSONObject key by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/569

### Removed

- Remove duplicated test by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/564
- Remove InternalOpInfo by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/566

### Fixed

- Fix `pathToTreePos` TC by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/571
- Fix GC to remove all removed nodes by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/568
- Expose pathToIndex API by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/567

## [0.4.4] - 2023-07-05

### Changed

- Cleanup of test-related terminology by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/562
- Use TreeRangeStruct to represent tree selection by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/561

## [0.4.3] - 2023-06-29

### Added

- Apply garbage collection to tree by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/550

### Changed

- Cleanup TextChange by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/551

### Fixed

- Fix garbage collection bug by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/555

## [0.4.2] - 2023-06-19

### Added

- Support for OperationInfo inference on Document.subscribe by @easylogic in https://github.com/yorkie-team/yorkie-js-sdk/pull/535
- Add peer selection display example by @easylogic in https://github.com/yorkie-team/yorkie-js-sdk/pull/544
- Implement Tree.Style and Tree.StyleByPath by @JOOHOJANG, @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/542

## [0.4.1] - 2023-06-09

### Changed

- Bump vite from 3.2.5 to 3.2.7 by @dependabot in https://github.com/yorkie-team/yorkie-js-sdk/pull/531
- change to next method as synchronously by @easylogic in https://github.com/yorkie-team/yorkie-js-sdk/pull/526
- Change the value of XXXChange to Change in Document.subscribe by @easylogic in https://github.com/yorkie-team/yorkie-js-sdk/pull/538
- Replace Tree.onChanges with Document.subscribe by @easylogic in https://github.com/yorkie-team/yorkie-js-sdk/pull/523

## [0.4.0] - 2023-06-05

### Added

- Implement yorkie.Tree for text editors using tree model by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/507

### Changed

- Bump socket.io-parser from 4.2.1 to 4.2.3 by @dependabot in https://github.com/yorkie-team/yorkie-js-sdk/pull/516
- Replace Text.onChanges with Document.subscribe by @easylogic in https://github.com/yorkie-team/yorkie-js-sdk/pull/519

## [0.3.5] - 2023-05-22

### Changed

- Bump yaml and husky by @dependabot in https://github.com/yorkie-team/yorkie-js-sdk/pull/505
- Apply Integration of SDK and Admin RPC Server by @krapie in https://github.com/yorkie-team/yorkie-js-sdk/pull/512

### Fixed

- Fix quill example page image rendering issue by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/504
- Add actor to ChangeInfo / update api-reference by @JOOHOJANG in https://github.com/yorkie-team/yorkie-js-sdk/pull/508

## [0.3.4] - 2023-04-18

### Added

- Add the `document.subscribe(targetPath, (event) => {})`, which enables users to subscribe to a specific target in a document by @chacha912 in #487
- Add the `document.getValueByPath()` to get the value of a document by specifying the path by @chacha912 in #487
- Add benchmark tests for yorkie.Document by @JOOHOJANG in #494
- Add client sync mode, which enables users to pause and resume remote changes by @chacha912 in #495
- Add x-shard-key to APIs by @hackerwins in #486
- Add yorkie user agent in grpc metadata by @emplam27 in #488

### Changed

- Change Counter.increase() to remove the decimal part instead of using Math.floor() when a decimal number is passed as an argument by @JOOHOJANG in #496

### Fixed

- Return undefined when searching for presence of non-existent peer by @chacha912 in #493

## [0.3.3] - 2023-03-24

### Added

- Add optimization option in production mode by @easylogic in https://github.com/yorkie-team/yorkie-js-sdk/pull/474
- Add RemoveDocument API by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/480
- Add pause and resume to Client by @hackerwins in https://github.com/yorkie-team/yorkie-js-sdk/pull/482

### Changed

- Clarify the ClientEvent that is sent to client.subscribe by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/464
- Rename initialization to initialized in PeersChangedEvent by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/478

### Fixed

## [0.3.2] - 2023-02-27

### Fixed

- Fix ValueChange dependency by @krapie in https://github.com/yorkie-team/yorkie-js-sdk/pull/470

## [0.3.1] - 2023-02-27

### Added

- Add `delete` and `empty` method to `Text` data type by @cozitive in https://github.com/yorkie-team/yorkie-js-sdk/pull/454

### Changed

- Reduce bundle size for production by @easylogic in https://github.com/yorkie-team/yorkie-js-sdk/pull/460
- Remove string dependency of RGATreeSplit value by @cozitive in https://github.com/yorkie-team/yorkie-js-sdk/pull/459
- Remove priority queue from RHTPQMap and entire project by @blurfx in https://github.com/yorkie-team/yorkie-js-sdk/pull/462
- Modify config to run the webpack-bundle-analyzer when using `profile:bundle` script by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/468

### Fixed

- Fix invalid indexOf SplayTree with single node by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/463

## [0.3.0] - 2023-01-31

### Changed

- Merge Text and RichText by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/425
- Fix the value type of Counter and remove double type from Counter by @cozitive in https://github.com/yorkie-team/yorkie-js-sdk/pull/426
- Let Client.attach wait until stream initialization is finished by @cozitive in https://github.com/yorkie-team/yorkie-js-sdk/pull/440
- Add the toJS method to the ObjectProxy's handler by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/449

### Fixed

- Increase CRDT Counter in local change by @chacha912 in https://github.com/yorkie-team/yorkie-js-sdk/pull/441

## [0.2.20] - 2022-12-30

### Added

- Add benchmark tests by @parkeunae in #358, #359
- Add CodeMirror6 integration example by @blurfx in #394
- Add vuejs-kanban example by @hackerwins in #399
- Add profile-stack example by @chacha912 #414

### Changed

- Bump socket.io-parser from 4.0.4 to 4.0.5 by @dependabot in #403
- Bump engine.io and socket.io by @dependabot in #407
- Bump express from 4.17.1 to 4.18.2 by @dependabot in #411
- Bump minimatch from 3.0.4 to 3.1.2 by @dependabot in #412

### Fixed

- Fix issues identified during iOS SDK development by @hackerwins in #398
- Use uint64 for date value by @hackerwins in #408

## [0.2.19] - 2022-10-04

### Changed

- Rename keyOf to subPathOf: #391

### Fixed

- Remove unused nodeMapByCreatedAt in RHT: #386
- Change lamport from uint64 to int64: #390

## [0.2.16] - 2022-08-16

### Changed

- Apply generics to support any types of properties in RichText: #354

### Fixed

- Send peers-changed event to the user who updated one's own presence: #371
- Fix the error that occurs when importing JS SDK in Next.js: #378

## [0.2.15] - 2022-08-08

### Added

- Add snapshot event observer to Quill example: #365

### Changed

- Bump up proto files to the latest: #367
- Export Change APIs to generate history snapshots in admin: #368
- Change trie traverse parameter name to isTerminalIncluded: #363

## [0.2.14] - 2022-08-03

### Added

- Reduce the number of paths of change events: #351

### Fixed

- Fix the problem local changes were applied twice: #356
- Update CodeMirror example to handle snapshot events: #360

## [0.2.13] - 2022-07-27

### Added

- Support Quill embeds type to example project: #344

### Fixed

- Fix a bug when overwriting in Object: #349

## [0.2.12] - 2022-07-20

### Fixed

- Fix incorrect index for nodes newly created then concurrently removed: #334
- Fix initial value bug in counter proxy: #333

## [0.2.11] - 2022-07-14

### Fixed

- Escape string to return valid json: #330

## [0.2.10] - 2022-07-06

### Added

- Implement array methods with objects: #327

### Changed

- Improve performance deletion in Text: #326

### Fixed

- Fix a bug when deleting blocks concurrently: #328

## [0.2.9] - 2022-06-30

### Changed

- Implement inserting elements with splice() method: #318

### Fixed

- Revert text deletion improvements: #323

## [0.2.8] - 2022-06-22

### Added

- Add read-only Array methods to ArrayProxy: #310
- Add Array.splice to ArrayProxy: #317

### Changed

- Use types more strictly in Document.update: #314
- Revert Document and Text: #47478e7
- Improve performance deletion in Text: #312, #316

### Fixed

- Remove size cache from RGATreeList and use SplayTree instead: #315
- Fix bug when setting non-string values in Presence: #311

## [0.2.7] - 2022-05-25

### Fixed

- Expose constructors for user-accessible types

## [0.2.6] - 2022-05-25

### Changed

- Refine SDK interface: #300

## [0.2.5] - 2022-05-12

### Added

- Add apiKey option: #295

## [0.2.4] - 2022-05-10

### Changed

- Fix incorrect type hint in document.update handler: #289
- Rename Client Metadata to Presence: #293

### Removed

- Remove collection from document: #292

## [0.2.3] - 2022-04-07

### Changed

- Bump up yorkie.proto to 0.2.3

## [0.2.0] - 2021-12-19

2nd Year Release

### Added

- Garbage collection for Text and RichText
- Improve Client's metadata to be updatable
- Improved Peer Awareness
- Supporting TLS and Auth webhook

### Changed

### Removed

### Deprecated

## [0.1.11] - 2021-12-04

### Fixed

- Fix a bug where text nodes with tombstones were not counted: #263

## [0.1.10] - 2021-11-16

### Added

- Add Array.toJS() and Object.toJS(): #237

### Changed

- Print log message more accurately: #5ce95c6, #de05448

### Fixed

- Fix quill example page: #260

## [0.1.8] - 2021-10-21

### Fixed

- Hide clock from value of peers-changed event

## [0.1.7] - 2021-10-19

### Added

- Improve Client's metadata to be updatable: #240

### Fixed

- Fix reduce array size when deleting the same position: #229
- Handle special characters in keys of the path in change events: #247

## [0.1.6] - 2021-07-24

### Added

- Add client.getStatus and client.Metadata: #162f2d5

### Changed

- Change getElementByID to return undefined if the element doesnt exist: #208
- Change esnext to ES2019 in compiler target option: #197
- Clean up JS SDK Reference: #181, #218, #219

### Fixed

- Fix a bug where deleted values from objects are revivded after GC: #216

## [0.1.5] - 2021-06-05

### Added

- Add moveFront, moveAfter, moveLast, insertBefore to Array: #194, #203, #206, #207
- Add AuthInterceptor: #199

### Fixed

- Fix the concurrent editing issue of Move Operation: #196
- Fix a bug when pushing an array element in Array: #200

### Removed

- Delete RequestHeader in Protobuf

## [0.1.4] - 2021-05-15

### Added

### Changed

- Rename Document.getKey().toIDString() to Document.getKey(): #178
- Only display exported objects in JS SDK Reference: #179
- Rename Document to DocumentReplica: #10f2b72

### Fixed

- Fix a bug occurs when setting an empty string as a key: #182
- Fix a bug that the first element of an array was not deleted: #185
- Fix a bug that the size of the array increases when moving element: #186
- Fix a bug that did not move after pushing in same update: #188

## [0.1.3] - 2021-04-04

### Added

- Pass paths to change events: #162
- Support null and undefined values: #157
- Add type parameter to Document: #148

### Changed

- Rename getRootObject to getRoot: #158
- Rename updateSelection to select: #170

### Fixed

- Fix error that occurred when deleting value using missing key or index: #149
- Fix invalid states of SplayTree: #153
- Remove errors that occur when insPrev does not exist: #166

## [0.1.2] - 2021-02-14

### Added

- Add customizable metadata for peer awareness: #123
- Add garbage collection for Text and RichText: #137

### Changed

- Replace the type of client_id to a byte array to reduce payload: #133

### Fixed

- Fix a bug that attributes were lost when splitting RichText nodes: #136

## [0.1.1] - 2021-01-01

### Added

- Add garbage collect for Container type: #101

### Changed

- Update libs to fix security vulnerability: #103

### Fixed

- Fix quill paragraph style errors: #104
- Change Logger to receive all values: #100

## [0.1.0] - 2020-11-07

First public release

### Added

- Add `Client` and `Document`
- Add Custom CRDT data type `Text` for code editor
- Add Custom CRDT data type `RichText` for WYSIWYG editor
- Add examples: CodeMirror, Drawing, Quill
- Support Network Auto Recovery
- Add Peer Awareness
- Add Custom CRDT data type `Counter`

### Changed

### Removed

### Deprecated

[unreleased]: https://github.com/yorkie-team/yorkie-js-sdk/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/yorkie-team/yorkie-js-sdk/releases/tag/v0.1.0#
