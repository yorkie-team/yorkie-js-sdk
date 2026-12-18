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
