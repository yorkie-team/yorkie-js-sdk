**Created**: 2026-12-18

# Widgets: `<yorkie-annotations>`

Design: [widgets.md](../../design/widgets.md)

The fourth widget: notes pinned to a spot of a deployed page, with a sketch
that others watch grow live and can replay stroke by stroke. Ported from
`examples/react-drawing-comment`.

## Plan

- [x] Key prefix `annotations-`; core reused as is (`eager`, no readers
      channel, presence for drafts)
- [x] Model: notes under their own root keys (`n_<id>`), replies as a map
      created with the note, strokes as immutable comma-joined strings with
      time deltas; writers that clean and cap; a defensive reader with the
      limits (text 2000, 40 strokes and 4000 points a note, 200 notes and
      100 replies a note rendered); a defensive draft reader for presence
- [x] Sketch: decode with replay times, smooth drawing up to a time,
      eraser hit test, bounds and anchor
- [x] Strip: `● NOTES [0][3] OPEN`, Annotate and Hide notes toggles, pen
      tools in a row hung below the strip while annotating; Annotate hidden
      on coarse pointers
- [x] Layer (lazy chunk): host on `document.body` over `area`; viewport
      canvas for sketches and live drafts; numbered marker buttons in a list;
      capture layer while annotating that lets the strip through; keyboard
      pin placement
- [x] Draft: sent whole in presence at most every 80 ms; a click without a
      drag drops a text-only pin; Esc discards; post moves sketch and text
      into the document and clears the draft in one update
- [x] Card (dialog): text, author and color, time, replay (instant under
      reduced motion), replies, Resolve / Reopen, Delete own note with a
      confirm press, the different-width warning; Esc closes and returns
      focus to the marker
- [x] Recover from a refused write or an epoch mismatch like the counter
- [x] Tests: unit (model, sketch, element, layer) and integration against
      the local server (two visitors, live draft, post, reply, resolve,
      delete, hostile writer)
- [x] Docs: README section with limits, PRODUCT.md, DESIGN.md,
      `docs/design/widgets.md`, dev page
- [x] Browser check: two pages side by side, light and dark, narrow viewport
- [x] Self review: 3 rounds, all blocking findings fixed (see lessons)
- [ ] Rebase, draft PR, CI

## Decided

- Each note under its own root key, like comments: a shared
  `root.notes` container created by two first posts at once would lose one
- Positions are fractions of `area` (0..100000), plus the area width when
  drawn, for the different-width warning
- The layer, card and drawing code load in a lazy chunk once the document
  loads, so pages without annotations do not pay for them in the entry
- One identity store per page (`identities` in `identity.ts`), shared by
  comments and annotations, so a name set in one shows in the other
- The pen row hangs below the strip instead of widening it, so turning
  Annotate on does not reflow the host's line or the area
- The dev page leaves annotations out against the local server unless
  `?widgets=` asks for them (see Open)

## Open

- Each widget opens its own client and streams (comments and the counter
  two each, presence and annotations one each). With all four on a page
  against an HTTP/1.1 server, Chrome's six connections per host are all
  streams and pushes stall; the local docker server shows it. Yorkie's
  cloud is HTTP/2. A follow-up could share one client per `rpc-addr` and
  key across widgets.
- Touch drawing (pen and finger) is out of this release.
- Notes are anchored to area fractions; anchoring to DOM content (selector
  plus offset) could follow if reflowing pages need it.
- The presence overlay could move onto `AreaLayer`, which this change
  extracted from it.
- Markers and sketches are clipped to `area`'s rect only, not to its
  overflow ancestors, and sit above a sticky header by default; the README
  points to an `area` that scrolls with the page and to
  `--yorkie-overlay-z-index` (review round 1, non-blocking).
- Note numbers follow `createdAt`, so a note from a client whose clock is
  behind lands in the middle and renumbers newer ones (round 1).
- Reads scan every note key and every reply of a shown note on each
  change; only the rendered output is capped (round 1).
- A document past the server's size limit: the first refused post comes
  back as a draft, and a second refusal in the fresh session shows the
  error phase. Staying attached and read-only would keep the notes
  readable (round 1).

