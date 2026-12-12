**Created**: 2026-12-12

# Widgets: `<yorkie-counter>`

Design: [widgets.md](../../../../design/widgets.md)

## Plan

- [x] Refactor a shared base out of `<yorkie-comments>`: attributes, setup
      and invalid-key messages, lazy connect, release on removal,
      `pagehide`/`pageshow`, reconnect on attribute change, the reading-now
      channel, status and Try again
- [x] Key: `deriveDocumentKey(location, prefix)` with `comments-` as the
      default, so live threads keep their keys; the counter passes `views-`
- [x] Data layer: `{ views: Counter }`, attached with `disablePresence`;
      increment once per page load per key (module-level set), at most once;
      create a Long `new Counter(BigInt(0))` when absent; defensive read
      (not a Counter shows unknown and is never written; negative shows 0)
- [x] Element `<yorkie-counter>`: compact board strip (reading now, views,
      status), full digits up to 999,999 and truncated compact faces from
      1M, screen-reader text with en-US grouping, no live announcement of
      count changes
- [x] Tests: key prefix, once-per-load across reconnects and two elements,
      defensive read, display formatting; integration test with two clients
      against the local server
- [x] Bundle: entry and SDK chunk gzip sizes before and after; entry growth
      about 4 KB gzip or less; update the sizes in the README and design doc
- [x] Docs: design doc, README, PRODUCT.md, dev page
- [x] Review: code, accessibility, visual check at 390 and 1280 widths, light and dark
- [x] PR (#1584)

## Decided

- Page views, not unique visitors: `DedupCounter` actor ids are
  client-supplied and spoofable (yorkie#2289)
- The first-view race (two first visitors each create `views`) is accepted:
  it costs one count, not a visitor's content
- The counter connects once the page is idle, not near the viewport: a
  counter in a footer must count readers who never scroll

## Out of scope

- Unique visitors, analytics, per-page history
