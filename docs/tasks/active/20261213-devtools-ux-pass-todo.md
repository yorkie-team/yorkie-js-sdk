**Created**: 2026-12-13

# Make the devtools panel read like a DevTools panel

## Problem

A second review of the devtools panel after #1592 (six parallel passes: visual
system, rendered accessibility evidence, task walkthroughs, measured
performance, copy and information architecture, comparable tools) found:

- Expanding History leaves the event detail 0-40px tall, so the selected
  change cannot be read without dragging the separator.
- `local-changes-dropped` and `write-rejected` sit in the collapsed
  Notifications list, styled like `synced`.
- Scrubbing History back changes the Document and Presence panes with nothing
  saying they show the past.
- The panel sets no font (Times headings, Arial buttons, 8px code), has no
  dark theme, and uses 42px card rows, so a bottom-docked panel shows 4 rows.
- The empty state does not name `enableDevtools`; nothing warns that devtools
  records changes and posts document data to the page.
- With History open, each appended change rebuilds every slider mark (~50ms at
  900 changes); selecting a large Text or Tree costs 0.5-0.6s per change.
- Detail opens only by mouse; icon buttons have no names; contrast is 1.86:1
  on the History buttons.
- Changes cannot be found by path, actor or type; presences show only hex IDs.

## Plan

- [ ] Wave 1: tokens, light/dark theme, fonts, icons, CSS split per pane
- [ ] Wave 1: timeline state in a context; enhanced events computed once
- [ ] Wave 2: History (slider perf, open height, tooltips, filter, live mode)
- [ ] Wave 2: shell (status bar, past-state banner, empty state, docking)
- [ ] Wave 2: Document/Tree/Detail (density, keyboard, search, copy,
      highlight, detail perf)
- [ ] Wave 2: Presence and Notifications (identity, data-loss prominence)
- [ ] Docs: README, design doc, `enableDevtools` JSDoc on production use
- [ ] Before/after captures
- [ ] Review rounds, verify:fast, PR

## Out of scope

- Per-change sync state (pending/acked) and export/import need a new SDK
  message and a protocol version; they stay in #1593.
