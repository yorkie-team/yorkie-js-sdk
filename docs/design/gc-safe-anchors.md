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
seen once it is detached. A document attached with `disableGC` has no row on the
server, so no peer waits for it: there every removal made by someone else counts
as collected. A replay whose target is removed is neither run nor sent.

A slot that gave way, or that this replica collected, leaves a record of where
it stood: in front of the slot that was placed for it, or that followed it.
Slots that stood next to each other are recorded one in front of the other, not
all in front of the same slot. With `[P, K, x, B, y, Q]`, where a peer removed
`K` and `B`, undoing the removals of `y` and then `x` puts `y` at the place of
`B`. The place of `K` has to move in front of `y` with it, or `x` comes back
behind `y`. Whether the removals were only reported or already collected must
not change the order.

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
`Remove` that is replayed on a snapshot runs even if a peer has removed its
target, or the container around it, since.

A stacked operation anchors on a slot, not on an element. Bringing an element
back puts it in a new slot, and the stacked operations anchored on the slot it
held follow it there. Those anchored on a slot it had already left keep their
anchor. The slot is the one a set was placed after (`getAnchorAt`), or the one
the element held before the removal or the move that is undone
(`getRestoredSlot`, which is local and never sent). With `[a, x, y, b]`, remove
`y`, move `x` to the end and set it: the undo of the removal names the place `x`
had before the move, so it follows the undo of the move and not the undo of the
set. Only operations on the same array follow, since a restored container and
the removed original share the slots below them.

What is below a container an undo restored shares its `createdAt` with the
removed original. A root built from a whole document, such as a rebuilt clone or
a loaded snapshot, lets the live one win (`CRDTRoot.preferLiveCopies`), as the
root that ran the undo does.

### Text

A restore of collected text names the nearest earlier node that no peer can have
collected: a live one, or a dead one whose removal the issuer has not sent yet.
The receiver puts the piece after it, or after an earlier piece of the same
insertion if one comes later, and skips what the issuer had not seen. Each later
piece of the same restore goes after the one before it.

What the issuer had seen is read from the version vector of its change. A client
attached with `disableGC` sends a vector that names only itself, whatever it has
seen, so for such a vector the clock decides: a node counts as unseen only if
its lamport is not below the restore's. Everything the client saw is below it. A
node typed concurrently can be below it too, and the piece then lands on the
wrong side of it. That includes the restore of a client with GC that has not
heard from anyone yet, whose vector looks the same.

### Known limits

- **`Text` undo.** With collection on and text inserted in between, some
  restores still land on different sides of a neighbour. In the paired fuzz
  (`text_undo_fuzz_test.ts`, 4000 seeds, 3 clients) 10 seeds fail at 40 steps
  and 37 at 80, against 42 and 155 before. Two known causes are left: a dead
  neighbour whose removal was already sent cannot be named, and only the first
  piece of a restore has an anchor of its own.
- **Anchors collected one after the other, the later one first.** With
  `[P, A, x, B, y, Q]`, if this replica collects `B` before `A`, both records
  name `Q`, and undoing the removals of `y` and then `x` gives `[P, y, x, Q]`.
  The replicas still agree. The Go SDK does the same.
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
