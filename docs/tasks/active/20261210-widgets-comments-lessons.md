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
never write. Two first posts within one round trip could still collide;
the per-comment keys below replaced the array and closed that race.

## jsdom was not the problem

The element integration test hung under jsdom and looked like an environment
issue. It was the key collision above; once fixed, the test passes under
vitest's jsdom environment against the local server.

## `hidden` loses to `display`

Reaction chips with `display: inline-flex` ignored the `hidden` attribute,
and the jsdom test still passed because it read the property. Only the
screenshot showed it. The stylesheet now has `[hidden] { display: none
!important }`.

## A shared container is a race even when created lazily

Creating `root.comments` on the first post only narrowed the window: two
first posts still each created the array and one comment was lost. Storing
each comment under its own root key removes the shared container, so the
integration test with two concurrent first comments keeps both.

## Everyone with the key is a writer, so reads must not trust the thread

A `comments` value that was not an array, or a `createdAt` of -1e17
(`toISOString` throws RangeError), stopped rendering for every reader. Reads
now validate each entry, skip what does not parse, and re-apply the
write-time caps; mutations ignore missing or malformed comments.

## A custom property with currentColor resolves where it is used

`--focus: color-mix(..., currentColor)` looked like one color but resolved
against each element's own text color, so the ring on the dark Post button
mixed with its light label and fell to about 1.5:1. Focus colors are now
fixed per theme.

## API Extractor drops `declare global`

`rollupTypes` removed the `HTMLElementTagNameMap` augmentation from the
rolled-up `.d.ts`. The Vite config appends it after the rollup, and the
exports check types `document.createElement('yorkie-comments')` without
skipLibCheck so a missing map fails there.

## Local review tooling is linted by the root config

With `v10_config_lookup_from_file`, the root ESLint run linted the Playwright
scripts under `.impeccable/tools` and failed `verify:fast`. An ignore-all
`eslint.config.mjs` inside `.impeccable/` (never committed) scopes it out
without touching tracked config.

## Arrivals widen the long-thread window

New comments raise the 50-row limit so visible rows never slide into "older".
A bulk write of 57 comments into a live page therefore shows all 57 until a
reload; that is acceptable for live arrivals, but a screenshot of the button
needs a fresh page.

