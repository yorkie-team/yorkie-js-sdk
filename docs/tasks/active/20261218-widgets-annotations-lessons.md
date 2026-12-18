**Created**: 2026-12-18

# Widgets: `<yorkie-annotations>` lessons

Design: [widgets.md](../../design/widgets.md)

- **Four widgets fill HTTP/1.1.** The browser check stalled with every
  widget on the dev page: B never saw A's draft, though the same flow
  passed under jsdom. Each widget keeps its own streams, six in all, which
  is every connection Chrome opens per host over HTTP/1.1; pushes queue
  behind them. With comments and the counter removed it worked. The dev
  page now picks widgets with `?widgets=`, and the README tells
  self-hosters to serve HTTP/2.
- **A strip that grows moves what it annotates.** In annotate mode the pen
  row widened the strip, the meta line wrapped, and every marker in the
  article shifted 42px against its text. The pen row now hangs below the
  strip, and the capture layer passes pointer events over both boxes.
- **Two identity stores drift.** Comments and annotations each made an
  `IdentityStore`; a name set in one stayed stale in the other's memory
  until a reload. One shared store fixes it.
- **A bare primitive under the root does not encode under jsdom.**
  `r.n_junk = 'string'` failed protobuf's `Uint8Array` check in the
  integration test; objects and arrays did not. The unit tests cover a
  primitive note instead.

## Review rounds

- **Round 1** (two reviewers, model and element / layer and UI, 13-15
  tool calls each). Blocking, fixed: Escape was taken page-wide in the
  capture phase, so Escape in a host's search box discarded a draft and
  canceled the host's dialog close; the marker focus ring was Board Ink at
  an offset, invisible on dark pages; a failed layer-chunk load left a
  live strip with disabled toggles and no "Try again"; one pending post
  was tracked, cleared only when nothing local was left, so recovery could
  lose all but the last post or restore one the server had stored.
  Non-blocking, fixed: focus dropped when markers were reordered or the
  open note was deleted by a peer; cards opened below the fold; IME Escape;
  the area lookup polled forever; input borders under 3:1; moving the
  element dropped the draft; a draft drawn while attaching was not sent;
  invalid entries could take the newest 200 slots; the stroke cache's
  fingerprint read raw values. Left open (todo): overflow clipping, clock
  skew in numbering, unbounded scans, a full document.
- **Round 2** (one reviewer on the two fix commits, 19 tool calls).
  Blocking, fixed: the chunk-failure error phase left the session open, so
  a stream, offline or online event set the phase back to live without the
  layer; it now closes the session first, as `recover` does (checked in
  Chromium with the chunk request aborted, then offline/online events, then
  Try again). Scoping Escape broke closing a card opened by a mouse click
  in Safari and Firefox, which leave focus on the body. Non-blocking,
  fixed: the card jumped when its marker left the viewport (now clamped
  and kept level with the marker); a draft discarded while attaching
  stayed visible to peers (the current draft, null included, is sent once
  loaded).
- **Round 3** (one reviewer on the round-2 fix commit, 13 tool calls).
  Blocking, fixed: counting a draft as a reason to take Escape from the
  bare page let an Escape meant for a host overlay discard a note kept
  after leaving annotate mode, text included. From the bare page Escape
  now only closes a card (without `preventDefault`, so the host sees it
  too) or, while annotating, discards the draft. Non-blocking, left: the
  card can overlap the viewport edge by up to 16 px when its marker is
  within 16 px of it; one redundant `draft: null` presence write per
  connect. Three rounds is the cap, so this last fix was not re-reviewed.
- Lesson: each Escape fix widened or narrowed one condition and the next
  round found the case on the other side. Write the cases as a table
  first (where focus is × what is open × annotating) and test each row.
- **After the PR** (found by the homepage agent rendering the branch):
  the pen row could not be clicked where it hung over `area`, since the
  capture layer passed pointers to the strip only after a hover, so
  `elementFromPoint` and Playwright's hit check found the layer; it is
  now cut out of the capture surface with an even-odd `clip-path`. A
  peer's "is annotating" tag ran off the right edge, with no viewport
  clamp. A card flipped left over its own sketch on narrow viewports; it
  now goes right of the sketch, else left, else below or above, and a
  docked card scrolls the sketch above itself and shrinks during replay.
  Lesson: the browser check measured what it was told to look at (the
  tag's text, a forced click) instead of geometry; check hit targets with
  a plain click and assert boxes against the viewport and each other.

