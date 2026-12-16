**Created**: 2026-12-16

# Name only nodes no peer can have collected

JS port of yorkie-team/yorkie#2458. Design:
[gc-safe-anchors.md](../../design/gc-safe-anchors.md) and
[pre-attach-ticket-reissue.md](../../design/pre-attach-ticket-reissue.md).

## Plan

- [x] Send a set on a moved array element as `Add` and `Remove`
- [x] Place purged text where the undo issuer saw it
- [x] Resolve undo anchors from what the producer has sent, with unit tests
- [x] Follow the actor of a queued array operation when a document attaches
      under an explicit key
- [x] Treat a detached document as having reported all it saw
- [x] Walk each removed slot once per replay
- [x] Port Go's tests for undo under a restored container
- [x] Paired Array fuzz, undo oracle, paired Text fuzz, `pnpm verify:fast`
- [ ] Integration tests against a server
- [ ] Merge after the server change

## Follow-ups

- Re-issue pre-attach tickets for explicit-key clients
- Keep the real actor on detach
- The rest of `Text` undo with collection on
- A delete of an object key that is already removed sends a `Remove` again. A
  peer that collected the member rejects it. Also on main before this change.
- Undo of one change that set the same array index twice restores both values.
  The second reverse still names the value the first one replaced. Also on main
  before this change.
