# Harden FlatTree (Tree v3) after local review

**Created**: 2026-12-07

A local review of the FlatTree branch (`feat/flat-tree`) in this repository
and in yorkie found unbounded decoding, an unbounded parser, restores
that could half apply, a range-style undo that overwrote other writes, and
event paths taken from the wrong tree. Each behavioral finding gets a test
that fails before the fix, in both SDKs where it applies; the encoding does
not change. Design: [flat-tree.md](../../design/flat-tree.md).

## Plan

1. Reproduce each finding with a failing test (Go and JS where it applies).
2. Fix it in both SDKs with the same behavior and encoding.
3. Write the design document.
4. Verify: unit and conformance tests, lint, the test space (Go a3 and sets,
   JS sets) against the last baseline, the JS events against Go's
   `FlatTreeChanges`, Go integration with `-race`, and the JS FlatTree
   integration tests against a server built from this branch.

## Checklist

- [x] Bound the ghost count a message decodes into: tokens counted before
      allocation under `MaxFlatTreeTokens` (aada90e5; yorkie 92c92be3; the
      budget was per tree, made per message in round 2)
- [x] Re-issue the tickets inside a FlatTree value before attach: already
      done here, now tested (e766ea47; yorkie e0be4e61 fixed its side)
- [x] Bound content expressions: `MaxContentExprDepth` 64,
      `MaxContentExprLength` 4096 UTF-8 bytes (050bf958)
- [x] Refuse ghosts in edit content and restore spans; make refill strict and
      atomic (aada90e5, ec943e3f)
- [x] Undo a range style marker by marker (ec177ca4)
- [x] Investigate the ghost ledger join: no divergence, pinned by
      `flat_ghost_ledger_test.ts` (24010d3e)
- [x] Validate a restore in full before it changes anything (ec943e3f)
- [x] Unlink a purged value that cannot be a ghost (3dd95278)
- [x] Locate each event in the tree the events before it left, and fall back
      to the block events instead of swallowing a path error (a0886b4e);
      yorkie computes no paths
- [x] Design document and this task pair
- [x] tsc, eslint, license check, and `vitest run test/unit test/conformance`
      (only the 23 known failures of `offline_persist_sync` and
      `persist_disabled`)
- [x] Test space: a3 and sets judgments unchanged (no `L*` broke); 17 sets
      cells change XML, all from the range-style undo, the same 17 in
      yorkie's run; sets equal to yorkie's in judgments, XML and views; events
      equal to yorkie's `FlatTreeChanges` in every set
- [x] Integration: `test/integration/flat_tree_test.ts` against a server
      built from yorkie's `feat/flat-tree`
- [x] Round 2 review: undo of a range style as one range write per piece,
      up to the next piece, so a copy split off concurrently with the undo is
      reached and the redo is symmetric; a piece split off since gets the
      previous value of the last changed marker before it, not the origin's,
      and is undone even when the origin kept a newer value (7861dd42)
- [x] Round 2: one `MaxFlatTreeTokens` budget per message (change pack,
      snapshot), not per tree; a refusal names the limit the run had
      (09d96cf7)
- [x] Round 2: event paths that cannot be located fall back to the block
      change, else `[]`, after the CRDT changed rather than throwing
      (e3923bec)
- [x] Round 2: canRefill checked before a ghost's removal is cancelled, and
      a failed restore still accounts for the re-removal; both unreachable
      after `validateRestore`, pinned (2a2ed846)
- [x] Round 2 verification: the gate; JS sets `cr2` against `cr`: 16 cells
      change XML and views, the same 16 as yorkie's run, all back to their
      result before round 1; equal to yorkie's `cr2` in XML and views; events
      equal to `FlatTreeChanges` (1,144,786 events); `flat_tree_test.ts` (11)
      against yorkie's branch server
- [x] Round 3: a restore failing past its check (only a broken invariant)
      returns what it did with the error, which `executeRestore` accounts
      before it throws (dacb0e42)
- [x] Round 3: the message budget counts ghost characters only; a change
      pack shares the budget with its snapshot (`getFlatGhosts`) (268403df)
- [x] Round 3: events that cannot be located go out as one whole-content
      replacement with a warning, not with empty paths (be474dda)
- [x] Round 3 verification: the gate; JS sets `cr3` against `cr2`: no cell
      changes, equal to yorkie's `cr3` in XML and views; events equal to
      `FlatTreeChanges` (1,144,786 events, 0 mismatches); `flat_tree_test.ts` (11) against yorkie's
      branch server
- [x] Round 4: `CRDTFlatTree.restore` marks the view dirty again when
      `rga.restore` throws, as when it reports broken; a throw in the span
      loop or after it comes back as broken, a `YorkieError` with code
      `ErrBrokenRestore` and the original as `cause`; `Text.restore`
      returns broken so `EditOperation` accounts before it throws; the
      spent ghost budget is clamped as in yorkie (36551370)
- [x] Round 4 verification: the gate; JS sets `cr4` against `cr3`: no cell
      changes, equal to yorkie's `cr4` in XML and views; events equal to
      `FlatTreeChanges` (1,144,786 events, 0 mismatches);
      `flat_tree_test.ts` (11) against yorkie's branch server
- [x] Round 5: the same kind check and no-op as yorkie, `validateRestore`
      returning its refusal; in restore a revived or recreated node is
      reported, with its size, as soon as it is live or in the tree, and
      `isolateRange` adds each split as it is made; a `Text` identity op
      checks its restore spans before it re-removes and accounts in a
      `finally`; the comment on `CRDTFlatTree.restore`'s catch says what it
      guards (fd98bd33)
- [x] Round 5 verification: the gate; JS sets `cr5` against `cr4`: no cell
      changes, equal to yorkie's `cr5` in XML and views; events equal to
      `FlatTreeChanges` (1,144,786 events, 0 mismatches);
      `flat_tree_test.ts` (11) against yorkie's branch server
- [x] Round 6: the same coverage check and replay-only no-op as yorkie;
      `restoreValidated` on `CRDTFlatTree` and `RGATreeSplit` so the spans
      are checked once (28ca5e82)
- [x] Round 6 verification: the gate; JS sets `cr6` against `cr5`: no cell
      changes, equal to yorkie's `cr6` in XML and views; events equal to
      `FlatTreeChanges` (1,144,786 events, 0 mismatches);
      `flat_tree_test.ts` (11) against yorkie's branch server
- [x] Round 7: no blocking finding, the review loop ends; nits fixed: a
      queued undo replayed into a rebuilt root (`applySnapshot`,
      `reissueActor`, `restoreAppendedChanges`) skips a refused restore, as
      yorkie's replay does, instead of aborting the replay; only the user's
      own undo or redo throws it; the broken-restore message no longer reads
      like the client's refusal. Verified: the gate; sets `cr7` against
      `cr6` no cell changes, equal to yorkie's `cr7`; `flat_tree_test.ts`
      (11) against yorkie's branch server
- [x] Split attributes (decided "C" option): a split may give the outermost
      node it creates its full attribute set (yorkie `EditWithSplitAttrs`,
      `EditByPathWithSplitAttrs`, `SplitByPath(path, attrs)`; the JS SDK a
      trailing `splitAttrs` on `edit`, `editByPath`, `splitByPath`); a key
      kept with the same value keeps the copied register, a changed or new
      key and a removal take the edit's ticket; carried in the split marker,
      no encoding change; events are the split and styles of the new block.
      A pin shows a split then a style of the new block duplicating ids
      against a concurrent split; a cross fixture `splitAttrs`. Verified:
      the gates and `make lint`; sets `c1` against `cr7` no cell changes in
      both SDKs, Go and JS `c1` equal in XML and views; integration with
      `-race` (7 tests, 185 subtests) and JS `flat_tree_test.ts` (11)
- [ ] Table merged cells (deferred; see the design's Known Limitations)
- [ ] Archive this pair before the pull request merges

## Known limitations for the PR body

Non-blocking findings of the review rounds, with the design's Known
Limitations:

- Table merged cells are deferred.
- A column insert concurrent with a row insert at the same token may
  misorder the columns of the new row.
- The undo of a range style gives a concurrently pasted marker between two
  pieces the previous value of the piece before it.
- The ghost budget is per message (2^24 ghost characters), so a document
  whose FlatTrees together hold more cannot load from a snapshot.
- One tree holds at most 2^24 tokens.
- JS event paths after a structural change in the same event are read from
  a tree with adjacent text joined.
- Only the kinds of a restore span's tokens are checked; a forged span with
  other characters leaves a ghosted replica and one holding the tombstone
  with different text. The push path checks no kinds; a wrong kind replays
  as a no-op.
- Found before this work: yorkie's `Text` restore failing past its check
  drops what it did (the JS SDK accounts it); `findRestoreAnchor`'s fallback
  split drops its size, in both.
