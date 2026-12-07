**Created**: 2026-12-06
Tracked as #1572

# Send the last local change before a keepalive deactivate

## Problem

Since v0.7.27 (#1522), `deactivate({ keepalive: true })` tears the client
down locally in the same turn it sends `DeactivateClient`. A keepalive
`detach` started in that same turn is still parked at its first `await`
(`waitForSyncComplete`) when the teardown runs, so it wakes to a session it
no longer owns and returns without sending anything. The change the user made
just before leaving is lost, silently.

`DeactivateClient` carries no change pack, so calling `deactivate` alone —
what the docs recommend, what `deactivateOnUnload` and React's
`YorkieProvider` do — loses unpushed changes too, on every version.

Sending both requests at once is not enough either. The server's
`DeactivateClient` is asynchronous by default, and a `DetachDocument` that
lands after it is refused (`ensure activated client`, or
`change clientSeq must increase by one`). Measured on a v0.7.29 server: with
the `await` removed, same-turn calls still lost 12–17% of changes, and every
one when the detach arrived 5ms late.

## Plan

- [x] `deactivateKeepalive`: when any document holds operations the server
      has not acknowledged, send a keepalive `DetachDocument` for every
      attached document (dirty ones first), tear down locally at once, and
      send `DeactivateClient` once the detaches settle. Otherwise send
      `DeactivateClient` alone, at once, as before.
- [x] Presence-only changes do not count as unpushed: the server clears the
      client's presence when it deactivates (`Document.hasLocalOperations`).
- [x] A detach sent on the way out (`leaving`) skips `waitForSyncComplete`:
      the server skips changes it already took, PushPull and DetachDocument
      take the same per-client document lock there, and its response is
      never applied. A keepalive detach the app calls on its own still waits.
- [x] A keepalive detach sends its presence in full
      (`restorePresencePatches`), so a lost presence base cannot refuse it —
      the resend that answers that refusal would come after teardown.
- [x] A document whose writes the server refuses is left to
      `DeactivateClient`, whose server-side detach also clears its presence.
- [x] `syncInternal` records a refused push on the attachment
      (`markPushRefused`), next to the `write-rejected` it already publishes,
      so an explicit `client.sync()` and a Manual-mode document — neither of
      which the sync loop reaches — are left out of the keepalive detaches
      too. The record is separate from the sync loop's park
      (`markWriteRejected`), which only the loop sets, as on `main`: moving
      the park into `syncInternal` parked documents the loop had never
      refused, and unparking on `changeSyncMode` to undo that re-armed a
      refused document on every ProseMirror IME composition.
- [x] The wait on the detaches is bounded (`KeepaliveFlushTimeoutMs`, 10s):
      a detach that never answers must not hold `DeactivateClient` back for
      good on a caller that is still running.
- [x] Do not rely on a keepalive detach the app sent earlier: if it fails,
      its changes would be lost. The deactivate sends its own.
- [x] A detach that throws while it is built must not skip teardown.
- [x] Integration coverage in
      `packages/sdk/test/integration/keepalive_detach_order_test.ts`.
- [x] CHANGELOG: an Unreleased `Fixed` entry.
- [x] Clear the flush timer once the detaches settle.
- [x] Skip the presence clear on a leaving detach only when one is queued
      (`Document.hasLocalPresenceClear`), not whenever the attachment is
      detaching: `resync` marks it detaching without minting one.
- [x] Correct the comments that said a client's own detach clears presence.
- [x] Mark a write rejection before `sync-failed` is published.
- [x] Skip the presence clear only when the last queued presence change is a
      clear.
- [x] Take a leaving detach's push ack only while the document's checkpoint
      is the one the pack was built on.
- [x] Leave a client with an offline store to `DeactivateClient`: its store
      keeps the unpushed changes for the next attach, so it sends no leaving
      detach and its envelopes are not touched.

## Out of scope

- Closing the remaining gap: a page that closes outright processes no
  response and runs no timer, so neither the detach settlement nor the
  timeout reaches `DeactivateClient` and it is never sent. The documents are
  detached and the changes saved, but the client row stays activated, with
  nothing attached, until housekeeping deactivates it
  (`ClientDeactivateThreshold`, 24h by default). Nothing on the client can
  close it: `DeactivateClient` sent in the same turn as the detaches lost
  12–17% of the changes against a v0.7.29 server (see Problem), and sending
  it alone loses them all. It needs the server to take the changes and the
  deactivation in one request. → #1573
- A write-rejected document keeps its offline envelope, refused changes
  included, so the next attach replays them and is refused again. Clients
  with a store are not flushed, so this is the previous keepalive behaviour,
  unchanged. → #1576
- `resync` detaches without a presence clear, and a client's own
  `DetachDocument` does not clear presence on the server (measured on
  v0.7.29: the presence stays stored after the detach and after a later
  deactivation). The presence lingers until the re-attach puts it again.
  Pre-existing; the comments now say so instead of the opposite.
  → yorkie-team/yorkie#2438
- Docs (`js-sdk.mdx`): describe the new behaviour once released. → #1577
- Keepalive bodies share a ~64 KiB browser quota. Dirty documents go first,
  but if their pending changes exceed it, a refused detach loses them.
  → #1574
- `restorePresencePatches` rewrites only the earliest pending patch. A pack
  whose first patch the server already took, followed by a lost presence
  base, can still be refused. Narrow; needs a Document-level change.
  → #1575

## Verification

- `pnpm verify:fast`
- Against a v0.7.29 server:
  `pnpm sdk exec vitest run test/integration/keepalive_detach_order_test.ts`
  plus the `client`, `document`, `presence`, `duplicate_attach` and `channel`
  integration suites.
- A local `yorkie:latest` older than v0.7.24 hides the server-side race
  (#2112 stale client cache): it accepts a detach after deactivation.
