**Created**: 2026-12-12

# Widgets: `<yorkie-counter>` lessons

Design: [widgets.md](../../../../design/widgets.md)

- **A view counter must not connect lazily.** The first cut reused the
  comments widget's connect-near-viewport, so a counter in a footer never
  counted a reader who left without scrolling. Counting is the product, so
  the counter connects once the page is idle (`eager` hook).
- **The first-view race is real.** Two clients that both find no `views`
  each create a Counter and one count is lost; reproduced against a local
  server and kept as an asserted test. After the counter exists, concurrent
  increments add up exactly.
- **`new Counter(0)` is Int32.** A page-view count can outgrow it and wrap
  negative; create counters that may grow without bound as Long
  (`new Counter(BigInt(0))`).
- **Once-per-load guards need the full identity.** Keying the guard by
  document key alone let a second project on the same page skip its count;
  the key now includes the server and API key.
- **Plain HTTP/1.1 caps a page at six connections per host.** Each widget
  holds two streams, so comments plus two counters stalled on a local
  server. The hosted API is HTTP/2; the README notes the limit.
- **Composition kept SDK types out of the `.d.ts`.** An abstract base class
  with protected SDK-typed members failed the API Extractor rollup.
