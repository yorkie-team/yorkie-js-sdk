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
- [x] Strip: `● NOTES [ ][3] OPEN`, Annotate and Hide notes toggles, pen
      tools in a row hung below the strip while annotating; Pin and Done on
      coarse pointers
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
- [x] Draft PR (#1612)

### Review fixes (code review and UX critique)

- [x] Keyboard pin re-centers when it has scrolled away or annotate mode
      was left (code review)
- [x] Annotate reads as the strip's main action: hairline outline at rest
- [x] Caption under the strip while annotating, hanging over the page so
      nothing moves, hidden after the first stroke or pin
- [x] Pen row becomes a chip with a popover; one ring selection style
- [x] Count is a button to the next open note (Shift for the previous);
      card Previous / Next
- [x] Esc arms before discarding a draft with work; Cmd/Ctrl+Z undo and
      redo of strokes; annotate stays on after Post
- [x] Unposted pin drawn dashed; reply count badge on markers
- [x] Cards keep off the strip, caption and popover
- [x] Resolve records `resolvedBy` and `resolvedAt`, shown as "Resolved by
      Ana · 12:04"; replies take a name while none is saved
- [x] Authors hear replies and resolves from others, not from their own
      other tabs
- [x] Touch pins text notes (Pin / Done); 44px card targets on touch
- [x] Docs: README, DESIGN.md, PRODUCT.md, widgets design doc
- [x] Browser check at 1280 and 390 px and a touch context
- [x] With a mouse the pen chip keeps its slot (invisible, inert) at rest,
      so the strip no longer wraps to two lines at 390 px when annotating
      and the page no longer moves 21 px under the pen
- [ ] CI green on #1612

### Open items closed (touch, anchoring, markers, flaps)

- [x] Leading flap tiles are blank, not zero, on all four widgets: `[ ][3]`;
      a blank that gains a digit flips, a tile that empties goes blank
      (ed59ee43b)
- [x] A marker takes the color of its note's first stroke (a pin keeps the
      author's); resolved markers collapse to a 12px hollow dot that opens on
      hover, focus or an open card (a9cf4e102)
- [x] Touch draws from the pen chip: its popover starts with Pin only (taps
      pin, drags scroll), a pen tool turns on one-finger drawing, a second
      finger cancels the stroke (87e8808ca)
- [x] Notes anchor to the element under their spot: `#id` or an
      `nth-of-type` path from `area`, plus fractions of its box, with the area
      fractions as the fallback (9e19549ad)
- [x] Path anchors carry a hash of the element's opening text and find their
      own element when siblings are inserted or removed before it (a75522989)
- [x] One review pass on the merged code: a selector of ambiguous hex
      escapes hung the id pattern (now an escape ends in a space and a
      selector starts with `:scope` or `#id`), hashes past int32 came back
      from Yorkie as bigints (now 31 bits), every scroll frame re-ran every
      selector (now kept until the area's children change), and a spot that
      scrolled away before Post lost its anchor (now taken when set)
      (5a860370c)
- [x] Browser check at 1280, 600 and 390 px: each anchored marker within
      0.1 px of its paragraph, where area fractions alone were off by up to
      39 px at 390; a paragraph inserted live kept the marker on its own
- [x] Docs: README (touch, anchoring and its known limits, marker colors),
      DESIGN.md, PRODUCT.md, widgets design doc; sizes now about 41 KB gzip
      for the entry and 27 KB for the notes layer

## Decided

- Each note under its own root key, like comments: a shared
  `root.notes` container created by two first posts at once would lose one
- Positions are fractions of `area` (0..100000), plus the area width when
  drawn, for the different-width warning; since anchoring they are the
  fallback for a note with no anchor or whose element is gone
- Anchors are `#id` or an `nth-of-type` path of at most 8 steps, the only
  shapes the reader looks up, so a hostile selector cannot throw or hang;
  path anchors carry a text hash because a sibling inserted before the
  element moves the path onto its neighbor, and a mismatch falls back
  rather than pinning to the wrong paragraph
- A marker is colored by its note's first stroke; the card and label still
  name the author
- Touch starts as Pin only so the page keeps scrolling until a pen tool is
  picked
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

