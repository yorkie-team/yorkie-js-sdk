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
- [ ] Table merged cells (deferred; see the design's Known Limitations)
- [ ] Archive this pair before the pull request merges
