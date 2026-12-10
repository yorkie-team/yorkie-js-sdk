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
needs a fresh page. Round 3 of the self review capped the widening at 200
rows, since one hostile bulk write otherwise rendered every comment.


## Self review

Reviewer: the `superpowers:requesting-code-review` template, run as two
general-purpose subagents per round because the diff is over 130 KB (one
on the element and UI, one on the data layer, wiring and docs). This is
not the CI lens panel.

- Round 1: 6 blocking, all in the element, all fixed. A refused write
  left "Sending" and Live and lost the text. oklch/lab host colors were
  misread, and host theme toggles were not followed. A remote delete moved
  every row below it and took focus. A back/forward restore connected a
  widget that was never seen. `document-key` changes after connect were
  ignored. Minors fixed too: IME Enter, counter units, unsaved name on
  move, stale errors, client constructor throw, reader count clamp, stream
  state before load, stored id shape, memory-only identity, oversized
  stored bodies, doc drift, shrink-to-fit note. Left: URL canonicalization
  (`/blog/` and `/blog/index.html` get two threads) needs a decision; the
  refused-write path has no integration test because the local server
  cannot be made to hit its size limit; the lazy IntersectionObserver path
  and the reader count stay untested under jsdom.
- Round 2: 1 blocking, fixed. jsDelivr's bare package URL serves the
  entry from the package's parent directory, so the lazy chunk 404s; the
  README and design risks now say to keep the `/dist/...` path. The
  element slice came back clean. Minors fixed: refused comments restored
  from the posted text instead of rendered rows, focus kept and an
  over-limit notice after a refused write, a stale error on attribute
  change, a dead branch, U+061C and U+2060-2064 stripped, a split
  surrogate dropped, widgets built before the first publish, PRODUCT.md
  no longer promising edits, a browser-only import note. Left: a refused
  write can hand back a comment the server already stored when two posts
  share a round trip at the size limit (rare, and the duplicate can be
  deleted); `verify:fast` does not type-check widgets (the CI build does);
  the exports check reads one chunk (the build emits one).
- Round 2 dispute: "A failed rename save reverts on the next storage
  event (`identity.ts:123-133`) ... Fix: keep `persisted` true when the id
  was already stored." Keeping `persisted` true makes `forget()` reload
  storage, which holds the old name, so the rename is lost either way.
  Storage refused the write; the id, which carries Delete, survives.
- Round 3: 2 blocking, fixed, and the loop stopped at its bound, so these
  fixes had no further review round. Combining marks without a cap let
  any visitor's comment paint over the host page; names and bodies now
  keep four marks per character. Live arrivals widened the 50-row window
  without a ceiling, so one bulk write rendered every comment in open
  tabs; the ceiling is 200 rows. The data slice came back clean. Minors
  fixed: stored names cut before cleaning, Hangul fillers and the soft
  hyphen stripped, focus kept on a remote delete and on "Show older",
  Post during an error no longer moves focus, over-limit restored text
  refused instead of cut, README focus defaults, private and local paths
  out of the docs. Left for a person: `license`, `repository` and
  `homepage` in the widgets `package.json` (react, schema and prosemirror
  lack `repository` too); the first publish of the new package name runs
  after four irreversible publishes, so confirm `NPM_TOKEN` can create
  `@yorkie-js/widgets` before the first release.
