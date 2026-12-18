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

