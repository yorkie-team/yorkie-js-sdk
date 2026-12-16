**Created**: 2026-12-16

# Name only nodes no peer can have collected lessons

- **A ticket can be a time and a name at once.** A move's `executedAt` also
  names its slot. Rewriting it in the queue alone left the document and its
  peers with two names for one slot, and only a peer's later edit showed it.
- **Renaming everything was wrong too.** Two clients that create the same
  container before an attach share its `createdAt`. Renaming the Set's ticket
  in the root made one of them lose its own edits. Only array operations are
  followed.
- **Compare with main seed by seed.** Totals hid this: the rename fixed
  hundreds of seeds and broke others. Listing the seeds that pass on main and
  fail here found each wrong rule.
- **A fuzz that fails on every seed compares nothing.** Text filled before an
  attach fails 100% on both sides, so its "no worse" says nothing.
- **Check that a test can fail.** A test that edited through `doc.getRoot()`
  inside `update` changed nothing and passed. Deleting the line under test
  showed it.
