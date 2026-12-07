**Created**: 2026-12-06

# Lessons — Send the last local change before a keepalive deactivate

## Notes

- The detach was not dropped by the network but by the SDK: one `await`
  before the request is enough for a same-turn teardown to take the session
  away. Removing only that `await` moves the race to the server, where
  `DeactivateClient` runs asynchronously; ordering needs the client to send
  `DeactivateClient` after the detach is answered, or one request.
- A server older than v0.7.24 accepts a detach from a deactivated client
  (stale client cache, yorkie#2112), so every ordering looks safe there.
  Measure on a current server.
- "Detach every document, not only the dirty ones" is what keeps the cost of
  a `DeactivateClient` that never leaves small: the server is left with an
  empty client row instead of attached documents that pin GC.
- The server clears presence only on the deactivate path. A client's own
  `DetachDocument` does not, so the presence clear the SDK mints on detach is
  not redundant.

## Self review

Four rounds of `/code-review` over the working-tree diff (one over the
three-round cap, since round 3 led to a restructure that had not been
reviewed).

### Round 1

- A failed keepalive detach left its promise on the attachment, so a later
  deactivate reused it and never detached again. Fixed, then made moot in
  round 3.
- The presence-base resend was gated on session ownership, which a leaving
  detach loses at once. Fixed in round 2 by never needing the resend.
- A standalone keepalive detach that skipped the sync wait could apply the
  same remote changes twice on a live page. Restricted the skip to the
  leaving path. Not reproduced, but the restriction costs nothing there.
- Smaller: refused documents held `DeactivateClient` back, the quota order,
  a second presence clear, missing JSDoc, fixed sleeps in tests.

### Round 2

- Rebuilding the pack after teardown stamped the initial actor on the
  resend (`applyStatus(Detached)` calls `setActor(InitialActorID)`). Replaced
  the resend with a full presence on every keepalive detach.
- Refused documents left out of the detaches stayed attached when the page
  closed. They now leave with the others, without their changes.

### Round 3

- Discarding a refused document's queue suspended minting and skipped the
  store and the drop event. Replaced with a pack that leaves the changes out,
  without touching the document.
- Reusing an earlier keepalive detach meant its failure lost the changes.
  Dropped the reuse: the deactivate always sends its own detach.
- A synchronous throw while building one detach skipped teardown. Guarded.

### Round 4

- Doc and comment fixes only (`deactivate`'s `@param`, the catch comment),
  and the refused path no longer rewrites presence patches.

### Findings believed wrong

- Rounds 2–4: "a delayed `DeactivateClient` deactivates a session re-activated
  under the same key, because the server returns the same client ID".
  `ActivateClient` inserts a new row with `types.NewID()` on every activation
  (yorkie `server/backend/database/mongo/client.go` `ActivateClient`, and the
  memory backend likewise); only the actor derived from the key is stable.
  The delayed request names the old ID, which is the session meant to go.
- Round 4: channel sessions left behind when `DeactivateClient` is not sent.
  The server's deactivate never touched channels; they expire by heartbeat
  TTL either way.

### Round 5

- A `leaving` detach pushed the local changes but reconciled nothing, so the
  same changes could go out again from a later re-attach or from the offline
  envelope — under a new client, which the server takes as new content rather
  than skipping by `clientSeq`. The response now takes the push ack
  (`acknowledgePushedChanges`) and clears the store entry, both guarded on
  nothing having taken the document over since.
- Covered the deferred `DeactivateClient` with unit cases: it waits for the
  flushing detach, carries the id of the session it closes even when the app
  activates again mid-flight, and the flush drops the pushed changes.
- The "no double apply" integration case asserted on a root `set`, which
  reads the same whether applied once or twice. Changed to an append on a
  list the server already holds.

### Round 6

- The deferred `DeactivateClient` had no bound: a detach that never answered
  held it back for good, including on callers that keep running (an SPA
  unmount, a page back from the back/forward cache). Capped the wait at
  `KeepaliveFlushTimeoutMs` (10s) and made the send idempotent.
- The page-close gap itself stays open and is not closable from the client:
  the only alternatives are sending `DeactivateClient` in the same turn as
  the detaches (12–17% of changes lost, measured) or alone (all of them).
  Recorded under "Out of scope" with the measurement.

### CodeRabbit on #1572

- Sending a refused document's detach without its changes left its
  presence behind: a client's own `DetachDocument` does not clear presence
  on the server, and the refused document cannot mint the clear. Reverted to
  leaving it to `DeactivateClient`, which clears presence on its server-side
  detach; the cost is that it stays attached until housekeeping if the page
  closes first. `excludeLocalChanges` went with it.
- Test keys put the timestamp after the title, and `toDocKey` keeps 120
  characters, so long titles lost it and reruns could read an earlier run.
  The timestamp now leads.
- CHANGELOG wording now says the flush is best effort.
- Recorded as out of scope: the keepalive quota, a stalled clean detach on a
  live page, multi-patch presence packs, and `sync()` not marking a refused
  document.

### Cleanup after round 5

- The flush timer outlived a settled flush; it is cleared now, and the unit
  tests pin the 10s bound and the answered-first order.
- `skipPresenceClear: a.isDetaching()` assumed a detach under way had minted
  the clear, but `resync` marks the attachment detaching first. Measured on
  v0.7.29 that a client's own detach leaves the presence stored, and that a
  later deactivation does not clear it for a document already detached, so a
  skipped clear is a lasting stale presence. The skip now checks for a queued
  clear.
- Three comments claimed the server clears presence on a client's own detach;
  rewritten to what the server does.

### CodeRabbit on 9dec44e6–140e635d

- The leaving detach's reconciliation (9dec44e6) had two scoping gaps. Its
  push ack checked only that the document was not attached, so an answer
  arriving after a re-anchor — which restarts `clientSeq` — could drop changes
  it never carried; it now needs the checkpoint the pack was built on. Its
  store removal checked only this client's `attachmentMap`, but the envelope is
  keyed by API key, client key and document, so another client of the same key
  could own it by then; it now needs the document's session lock.
- `sync-failed` was published before the rejection mark, so a subscriber that
  deactivates from it saw an unmarked document. The mark comes first.
- "A clear is queued" was too loose: clear followed by put leaves the put
  stored. Only a clear that is the last queued presence change skips the
  leaving detach's own clear.

### Round 7

- The session-lock guard on the store removal was itself the problem: holding
  the lock, even briefly, makes a concurrent attach of the document fail fast
  with `ErrDocumentOpenElsewhere`, and a lock released by a replacement
  client's own teardown still let a late answer delete its envelope. A client
  with an offline store now sends no leaving detach at all. Its store already
  keeps the unpushed changes for the next attach, and flushing them as well
  would land them twice; the envelope is never touched.
- Finding believed wrong: "attached channels' sessions linger until the
  deactivate threshold when `DeactivateClient` is deferred". The server's
  `DeactivateClient` and `clients.Deactivate` never touch channels; channel
  sessions expire by heartbeat TTL (`server/backend/channel/manager.go`,
  15s by default) whether or not `DeactivateClient` arrives.
- `write-denial-recovery.md` repeated the "server drops presence on detach"
  premise; corrected to point at yorkie-team/yorkie#2438.


### Round 8

- "A client with an offline store sends no leaving detach" was too coarse. A
  store being configured does not mean the store holds the document: a first
  snapshot over `maxPersistBytes`/`maxPersistMillis` latches persistence off
  and installs no subscription, and a poisoned log has a hole no restore can
  replay past. Those two documents had nothing carrying their unpushed
  changes. The skip is now per document — a live, unpoisoned persist entry —
  and the others flush as a storeless client's do.
- Flushing them means the server detaches their row, so the envelope they
  leave behind would make the next attach resume against it. It is dropped as
  the detach is sent: in the teardown turn, before any await and while the
  attachment still holds the document's session lock, which is what round 7's
  late-answer removal could not promise.

### Round 9

- Dropping the envelope *as* the detach is sent trades one loss for another:
  the request may be refused or never answered, and then the envelope — stale
  or holed as it is — is the only durable copy of the session. The removal now
  hangs off the detach's answer (`onFlushed`), which is also the only place
  success is knowable: after teardown the leaving detach's catch owns nothing,
  so its Promise resolves either way.
- Hanging it off the answer puts it past the session-lock release, so the
  envelope is no longer unambiguously ours — a page resuming from the
  back/forward cache can answer long after another tab took the document over.
  `removeFlushedEnvelope` probes the single-active-session lock first and skips
  when it is held. The probe is released before the removal rather than held
  across it: holding it would fail a concurrent attach with
  `ErrDocumentOpenElsewhere`, which is worse than the stale envelope it guards.

### Rounds 10–11

- Moving the sync loop's park into `syncInternal` (so a keepalive deactivate
  could leave out a document refused off the loop) changed the loop too: a
  Manual-mode document refused on an explicit sync stayed parked after the app
  switched it to Realtime. Unparking on `changeSyncMode` to undo that re-armed
  a refused document on every ProseMirror IME composition, which switches the
  mode itself (`binding.ts` `applySyncMode`), so the park stopped holding for
  CJK input.
- One flag was doing two jobs. The refusal a keepalive deactivate reads is now
  its own record (`markPushRefused`, set on every push path); the loop's park
  (`markWriteRejected`) is set by the loop alone, as on `main`, and nothing
  clears it on a mode switch. Both clear on an accepted push, before `synced`
  is published.
- Left as on `main`: a Realtime document refused on an explicit `sync(doc)`
  is pushed once more by the loop before the loop parks it, so the app hears
  the rejection twice. Skipping it from the record would bring back the
  Manual-to-Realtime case above.
