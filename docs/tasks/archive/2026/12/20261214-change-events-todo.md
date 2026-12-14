**Created**: 2026-12-14

# Change events on `Document.update`

Contract: the cross-repo change-events contract (yorkie owns the proto and
the webhook delivery; this repo owns sections 2, 3, 4 and 6).

## Plan

- [x] Copy `Change.events = 5` and `message ChangeEvent` into
      `resources.proto`; regenerate with `pnpm sdk build:proto`
- [x] `ChangeEventsCapability = 'change-events'`, learned from every pack
      the server returns (apply and acknowledge paths), reset on restore
- [x] `doc.update(updater, string | { message?, events? })`; a string keeps
      its meaning
- [x] Validate before the updater runs: at most 10 events; type 1-64 chars
      of `^[a-z0-9][a-z0-9._-]*$`; payload `JSON.stringify`-able, at most
      4096 UTF-8 bytes -> `ErrInvalidArgument`
- [x] Capability before the updater runs: not attached -> `ErrNotAttached`,
      attached without it -> `ErrUnimplemented`; `doc.supportsChangeEvents()`
- [x] Events through `ChangeContext` -> `Change` -> converter (both ways);
      undo/redo changes never carry them
- [x] Offline persistence: `ChangeStruct.events`, so a queued change keeps
      its events across `toBytes`/`fromBytes` and the per-change log;
      `reissueActor` keeps them
- [x] Unit tests (`test/unit/document/change_events_test.ts`)
- [x] Integration test behind `TEST_CHANGE_EVENTS=true`
      (`test/integration/change_events_test.ts`)
- [x] CHANGELOG
- [x] Run the integration test against a server built from the yorkie
      `change-events` branch
- [x] Self review, PR (#1599)

## Decided

- Events need a change to ride on: an updater that records nothing throws
  `ErrInvalidArgument` instead of dropping the events
- `events: []` is the same as no events and needs no capability
- The capability is not persisted; a restored document learns it again
  from the attach response

## Out of scope

- Android, iOS and Rust SDK parity
- Switching Wafflebase `notify.ts` to events (waits for the release)
