**Created**: 2026-12-13

# Widgets: `<yorkie-presence>` lessons

Design: [widgets.md](../../../../design/widgets.md)

- **A Channel is the wrong tool for cursors.** It fit the reading-now
  count, but it keeps no per-session data and every Broadcast reads
  MongoDB. Presence-only changes stay in the server's memory cache and
  bring join, leave and late-joiner state for free.
- **Smoothing is not optional.** Watch events arrive in batches of about
  100 ms, so raw positions jump. The example's spring hides that without
  the one-interval delay of spline interpolation, which also let the send
  rate drop from 40 ms to 80 ms.
- **Cursors on a reading page are a host decision.** Prior art (cursor-party
  on Matt Webb's blog) found them distracting and the room usually empty.
  The always-on part is a strip that works for one reader; cursors and ink
  are opt-in, with Quiet for visitors.

- **The example's Euler spring stutters at 30 fps.** With dt clamped to
  1/30 s, every other frame barely moves. The widget uses the closed-form
  solution of the same critically damped spring; a test checks that step
  sizes only rise, then only shrink, and fails on the Euler version.
- **A capture layer must leave its own controls reachable.** Draw mode's
  layer covered the strip when the strip sat inside `area`, so the toggle
  that leaves draw mode could not be clicked. Pointer events over the
  widget's own box now pass through.
- **A local expiry must remember what it expired.** The 3 s ink timeout
  was undone on every presence event until the dropped stroke was kept.
- **Pages pick the overlay's stacking.** A sticky header sat under the
  cursors until `--yorkie-overlay-z-index` let the host set it.
