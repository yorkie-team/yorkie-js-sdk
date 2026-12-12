**Created**: 2026-12-12

# Revision anchors: `serverSeq` and `epoch` on `RevisionSummary`

The server is adding `server_seq` and `epoch` to `RevisionSummary` so a
revision can be located in the document's change history: pass them to
`ListChanges` as `previous_seq` and `expected_epoch` to list the changes
made since. Both are 0 for revisions created before yorkie v0.7.32.

## Plan

- [x] Sync `packages/sdk/src/api/yorkie/v1/resources.proto` with yorkie
      main and add `server_seq = 6` and `epoch = 7` to `RevisionSummary`;
      `yorkie.proto` already matches
- [x] Regenerate `resources_pb.ts` with `pnpm sdk build:proto`
- [x] Expose `serverSeq: bigint` and `epoch: bigint` on `RevisionSummary`
      and map them in `converter.toRevisionSummary`
- [x] Update the typed `RevisionSummary` mocks in
      `packages/react/test/unit/useRevisions.test.tsx`
- [x] Unit test `test/unit/api/revision_converter_test.ts`: the anchor, an
      int64 above `Number.MAX_SAFE_INTEGER`, and the `0n` default
- [x] `pnpm verify:fast`

## Out of scope

- An integration assertion that a fresh revision has a non-zero anchor.
  CI runs against `yorkieteam/yorkie:latest`, which returns 0 until the
  server change is released.
- A client API that lists changes since a revision. It needs the
  `ListChanges` RPC, which the SDK does not call yet.
- A CHANGELOG entry. The maintainer writes it from the release notes at
  release time (`MAINTAINING.md`).

## Proto drift pulled in by the sync

Unrelated to this task, already on yorkie main:

- New `ChangeDigest` and `HistoryRange` messages (yorkie-team/yorkie#2448)
- `[deprecated = true]` on `ChangePack.min_synced_ticket`,
  `created_at_map_by_actor`, `JSONElementSimple.moved_at`/`removed_at` and
  `RGANode.next`, with comments on why they stay declared
- `Project.channel_batch_window` (29), `Project.webhook_signing_key` (30)
  and `UpdatableProjectFields.channel_batch_window` (24)

The SDK code does not read any of these, so only the generated file
changes.
