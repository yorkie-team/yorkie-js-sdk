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
      allocation, one budget per message (`MaxFlatTreeTokens`) (aada90e5;
      yorkie 92c92be3)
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
- [ ] Table merged cells (deferred; see the design's Known Limitations)
- [ ] Archive this pair before the pull request merges
