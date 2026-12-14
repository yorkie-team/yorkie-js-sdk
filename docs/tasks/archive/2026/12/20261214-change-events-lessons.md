**Created**: 2026-12-14

# Change events on `Document.update` lessons

- **Offline persistence does not go through the proto.** Pending changes
  are written as `ChangeStruct` (JSON with hex-encoded operations), so the
  converter alone would have lost events across a reload. The struct
  carries them now; a unit test covers both the envelope and the
  per-change log.
- **Capabilities arrive on two paths.** `applyChangePack` and
  `acknowledgePushedChanges` both learn `presence-patch`; `change-events`
  follows both, or a PushOnly document would keep a stale answer.
- **`Array.map` skips holes.** A sparse `events` array passed validation and
  only failed at push time, on every sync once persisted. Validation walks
  indices now. (Review round 1.)
- **A pull path must not decode what only the pusher owns.** Decoding
  events on pulled changes would have shown other actors' events through
  devtools `rawChange`. (Review round 1.)
