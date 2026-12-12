**Created**: 2026-12-13

# Widgets: `<yorkie-presence>`

Design: [widgets.md](../../../../design/widgets.md)

## Plan

- [x] Core hooks: skip the reading-now channel; attach the document with
      presence enabled; reuse `eager` connect
- [x] Identity: random friendly name and palette color, made once per
      browser under a widget-specific `localStorage` key; contrast checked
      against the board
- [x] Strip: `HERE NOW` count from `doc.getPresences()` (at least 1), up to
      five avatar dots plus `+K`, local visitor first, screen-reader text
- [x] Attributes: `cursors`, `ink` (needs `cursors`), `area` (default
      `body`); derived key prefix `presence-`
- [x] Sender: area-relative 0..10000 coordinates, rAF loop at most every
      80 ms, threshold hold-back and 100 ms rest flush; `null` on leave,
      hidden tab, 5 s idle and Quiet; coarse pointers never send
- [x] Receiver: spring per cursor (example constants), snap on jumps over
      25% of the area diagonal, on reappearance and under reduced motion;
      at most 8 cursors; never the local one
- [x] Overlay: host element on `document.body` with its own shadow root,
      `pointer-events: none`, `aria-hidden`, tracking `area`'s rect;
      removed with the widget
- [x] Quiet toggle (with `cursors`), remembered per browser
- [x] Ink (with `ink`): draw mode capture layer, Escape exits; stroke sent
      whole, trimmed to 1.5 s, at most 256 points; HiDPI canvas with
      quadratic midpoint curves and a tail taper; local stroke from
      pointer events
- [x] Tests: unit and integration against the local server
- [x] Bundle: entry and SDK chunk gzip before and after; entry growth about
      6 KB gzip or less; update the sizes in the README and design doc
- [x] Docs: design doc, README, PRODUCT.md
- [x] Dev page
- [x] Review: code, accessibility, visual check at 390 and 1280 widths,
      light and dark
- [x] PR (#1587)

## Decided

- Document presence, not Channel broadcast: per-session data, join/leave
  and late joiners come with presence; presence-only changes stay in the
  server's memory cache, while each Broadcast reads MongoDB
- Cursors and ink are host opt-in; visitors get a Quiet toggle
- Ink only in draw mode, never stored, sent whole with a size bound (#1540)
- Connect at idle, like the counter; no reading-now channel

## Out of scope

- Cursors anchored to page content, so they survive reflow
- Chat, persistent ink, verified names
