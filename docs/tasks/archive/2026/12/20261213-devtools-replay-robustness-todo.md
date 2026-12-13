**Created**: 2026-12-13
Tracked as #1592; follow-ups in #1593

# Keep the devtools panel fast and honest on long sessions

## Problem

A review of the devtools panel (four parallel passes: design, rendered
evidence, technical audit, debugging gaps) found that it degrades the longer a
page runs, and that it hides its own failures:

- While the user follows the tail of the history, every appended change
  replaces `selectedEventIndexInfo` with a new object, so the replay effect
  rebuilds the document from an empty one and re-applies every recorded event
  (`panel/index.tsx`). The cost of one change grows with the history.
- The SDK keeps every replay event of a registration with no bound
  (`devtools/index.ts`), even while no panel is open, and a full sync posts
  the whole list.
- A replay that throws stops at the last good event and logs to the console
  only. The slider still points at the newer event, so the panel shows a state
  that does not match the selected position. An empty history reads "1 / 0".
- `Change.fromStruct` runs unguarded while rendering the selected event
  (`tabs/History.tsx`); a struct it cannot read takes the whole panel to the
  error boundary, and "Try again" fails the same way.
- `doc::notification::partial` and `doc::sync::full` are not validated before
  they reach state.
- The presence tree builds ids as `${clientID}-${key}` and splits them on `-`
  (`tabs/Presence.tsx`), so a key that contains `-` selects nothing.
- Nothing tells the user when the SDK on the page and the extension come from
  different releases (the TODO in `contexts/YorkieSource.tsx`).

## Plan

- [x] SDK: bound the recording. Past the limit, the recording restarts from a
      snapshot of the document as it stands (`toReplayBaseline`), the same
      shape `resetDevtoolsRecording` already hands the panel, and the panel is
      told through a full sync. The baseline is a batch: the snapshot, plus
      Attached with the actor and Initialized with the online peers when the
      document is attached, so the Presence tab survives the restart. Unit
      tests in `test/unit/devtools_test.ts`.
- [x] SDK: announce the SDK version on `doc::available` (optional field, so
      older panels ignore it).
- [x] Panel: while following the tail, apply only the appended events to the
      replayed document instead of replaying from the start.
- [x] Panel: surface a replay that stopped early (event M of N) in the
      History toolbar; an empty history reads "0 / 0".
- [x] Panel: guard `Change.fromStruct` in the History detail.
- [x] Panel: validate `doc::sync::full` (array) and
      `doc::notification::partial` (object) before they reach state.
- [x] Panel: fix presence selection for keys that contain `-`.
- [x] Panel: show a notice when the page's SDK is newer than the extension
      (an exact compare would show on most pages; see lessons).
- [x] `scripts/capture-before-after/` for the devtools panel (bundle the
      panel with a mocked `chrome`, replay a scripted document, shoot,
      compose, publish), ported from the dashboard and homepage scripts.
- [x] Before → After screenshots in the PR body (#1592).
- [x] `pnpm verify:fast`, `pnpm devtools test`, `pnpm devtools typecheck`.

## Out of scope

Found by the same review, filed as #1593:

- DevTools theme fit: body font, dark theme, the 8px detail JSON.
- Docking layout: fixed 300px document pane, 42px rows, 80px History.
- Accessibility: icon-only buttons without names, removed focus outline,
  contrast below AA, mouse-only leaf selection.
- History slider DOM grows with the history (N marks, N×24px width).
- New debugging features: sync status bar, export/import of a recording,
  event filters and diff, tree search.
- A protocol version on `doc::available`, so the notice can tell an
  incompatible pair rather than a newer SDK.
- Back-port the capture script's hardening (flag validation, remote check
  before push, title escaping) to the dashboard and homepage copies.
