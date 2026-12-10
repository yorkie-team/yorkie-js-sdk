**Created**: 2026-12-10

# Widgets: `<yorkie-comments>` lessons

Design: [widgets.md](../../design/widgets.md)

## A channel cannot share its document's key

The first build attached the "reading now" channel under the document key.
Comments then stayed pending forever: the client keeps one attachment per key
across documents and channels, so the channel replaced the document's
attachment and the document stopped syncing. The channel key is now
`readers-` plus the document key with `.` replaced by `-` (channel keys use
`.` as a path separator).

## `initialRoot` races on a new thread

Two clients that attach an empty document at once each set
`comments = []`, and the later write wins, dropping anything pushed into the
losing array. The integration test lost a comment this way. The widget no
longer passes `initialRoot`; the first comment creates the array, so readers
never write. Two first posts within one round trip can still collide (design
doc, Risks).

## jsdom was not the problem

The element integration test hung under jsdom and looked like an environment
issue. It was the key collision above; once fixed, the test passes under
vitest's jsdom environment against the local server.

## `hidden` loses to `display`

Reaction chips with `display: inline-flex` ignored the `hidden` attribute,
and the jsdom test still passed because it read the property. Only the
screenshot showed it. The stylesheet now has `[hidden] { display: none
!important }`.
