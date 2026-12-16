---
created: 2026-12-16
updated: 2026-12-16
tags: [crdt, gc, undo-redo, array, text]
---

# Naming Only Nodes No Peer Can Have Collected

## Problem

A replica collects a removed node once every client has reported seeing the
removal. That is safe only while nobody names the node afterwards. Two kinds of
operation did:

- A set on a moved array element named the element's first slot, which the move
  had killed.
- An undo or a redo replayed the positions recorded when the original edit ran.

A peer that had collected the node placed the value elsewhere, or rejected the
change on every sync. This is the JS port of yorkie#2458. The server
repository's `docs/design/garbage-collection.md` and `docs/design/undo-redo.md`
hold the full reasoning; this document records what shows in this SDK.

### Goals

- With collection on, `Array` replicas end as they do with it off.
- No wire change. Stored changes keep their result.

### Non-Goals

- `Tree` undo, and the rest of `Text` undo (see "Known limits").

## Design

### A set on a moved element

The producer inserts the value after the slot it sees the element in
(`RGATreeList.setAnchor`). When that is not the element's first slot, the set is
queued and sent as an `Add` after it plus a `Remove` of the element, with one
ticket (`ArraySetOperation.lower`). Locally and in the undo stacks it stays an
`ArraySet`, and a received or stored `ArraySet` keeps the first-slot rule.

What an application sees:

| Where | Before | Now |
|-------|--------|-----|
| The client that sets | `array-set` | `array-set` |
| Its peers, element never moved | `array-set` | `array-set` |
| Its peers, element moved before | `array-set` | `add` and `remove` |
| The value after undo of a move and a set | at the first slot | where the element was |

A subscriber that handles `add` and `remove` needs no change. One that treats
`array-set` as "this item was edited" has to expect the pair as well.

### Undo and redo

A stacked operation keeps the position it captured and resolves it when it is
replayed (`crdt/history_anchor.ts`). A slot that a peer may have collected gives
way to the nearest slot in front that none can have. "May have" is judged by the
version vector of the last change pack sent, or by everything the document has
seen once it is detached. A collected slot leaves a record of where it stood. A
replay whose target is removed is neither run nor sent.

Building a pack counts as sending it. A request that fails may still have
reached the server, and a client cannot tell the two apart.

An operation that did not run leaves two things behind:

- The stacks keep the names they had. They move on to the new ticket only for
  an operation that ran, since no element got the ticket otherwise.
- Its ticket stays taken when its reverse went onto the other stack, because the
  reverse names it. If nothing of the undo or redo ran and no change is queued,
  the document advances its lamport and leaves `clientSeq` alone: the server
  rejects a gap there.

A queued undo or redo holds only what ran, and peers run all of it. So a
`Remove` that is replayed on a snapshot runs even if a peer has removed the
container around its target since.

### Text

A restore of collected text names a node its issuer sees live, and the receiver
skips what the issuer had not seen.

### Known limits

- **`Text` undo.** With collection on and text inserted in between, some
  restores still land on different sides of a neighbour. In the paired fuzz
  (`text_undo_fuzz_test.ts`, 4000 seeds, 3 clients) 13 seeds fail at 40 steps
  and 47 at 80, against 42 and 155 before.
- **Old SDKs.** A client that predates this still names dead slots, and its
  peers can diverge on that, whatever version they run. Mixed sessions get
  better, not clean, until those clients are gone.
- **Documents edited before an attach** under an explicit client key. See
  [Pre-Attach Ticket Re-issue](pre-attach-ticket-reissue.md).

### Follow-ups

- Re-issue for clients with an explicit key.
- Keep the real actor on detach. Resetting it is what lets an offline insert tie
  differently on the peers, and what makes them reject later edits of text typed
  offline. In a fuzz of 2000 runs that detach, edit and attach again, keeping it
  took the failures from 115 to 0 for `Array` and from 1902 to 54 for `Text`.

### Design Decisions

| Decision | Reason |
|----------|--------|
| Send the set as `Add` and `Remove` | Every released SDK and server applies the two the same way; a new field would be ignored by old ones |
| Keep `ArraySet` locally | Its reverse restores the old value in place |

## Alternatives Considered

| Alternative | Why not |
|-------------|---------|
| Resolve a collected slot on the receiver | Only the producer knows where it stood, and stored changes would change their result |
| Drop stacked operations whose position is gone | Undo would skip edits that can still be reversed |
