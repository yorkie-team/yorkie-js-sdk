**Created**: 2026-12-12

# Revision anchors: `serverSeq` and `epoch` on `RevisionSummary` lessons

- **int64 stays `bigint`.** `protoc-gen-es` emits `bigint` for int64, and
  the SDK keeps it on `ChangeID.serverSeq`, `Checkpoint` and
  `Document.epoch`. Narrowing to `number` would lose precision above
  `Number.MAX_SAFE_INTEGER` and make the anchor compare differently from
  the change IDs it is matched against.
- **Required fields break typed mocks.** Making the fields required on
  `RevisionSummary` made the `useRevisions` test mocks fail to typecheck.
  The fields stay required because the converter always fills them (with
  `0n` from an older server); code that builds a `RevisionSummary` by hand
  has to add them.
- **The test was checked against a removed mapping.** With the two lines
  in `toRevisionSummary` removed, all three cases fail, including the
  `0n` default, which a missing field would otherwise satisfy loosely.
