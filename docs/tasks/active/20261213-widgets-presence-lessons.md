**Created**: 2026-12-13

# Widgets: `<yorkie-presence>` lessons

Design: [widgets.md](../../design/widgets.md)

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
