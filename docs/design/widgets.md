---
created: 2026-12-10
updated: 2026-12-18
tags: [widgets, web-components, comments, counter, presence, cursors, annotations]
---

# Widgets: drop-in realtime widgets for static pages

## Problem

Static pages (plain HTML, Hugo, Astro, Jekyll, GitHub Pages) have no backend.
To add comments, developers reach for giscus, utterances, or Disqus, which are
request/response; live updates are paid or absent. Collaboration SDKs with live
UI (Liveblocks, Ably, Stream) ship React-only components and expect a token
server. A page-view count needs a counter service of its own, and showing
who else is on a page needs a realtime service of its own, and reviewing a
deployed page together means screenshots pasted into a chat. Yorkie can
offer live widgets that need only a public API key and one script tag.

### Goals

- `@yorkie-js/widgets`: Custom Elements that work from attributes alone, with
  no build step and no backend.
- `<yorkie-comments>`: a flat live comment thread with reactions and a
  "reading now" count.
- `<yorkie-counter>`: a live page-view count and the "reading now" count,
  small enough for a post header, a sidebar or a footer.
- `<yorkie-presence>`: who is on this page right now, as a strip of avatar
  dots, with live cursors and short-lived ink that the host can turn on.
- `<yorkie-annotations>`: notes pinned to spots of the page, each a text, a
  sketch or both, that others watch being drawn, replay, reply to and
  resolve.
- A small ES module entry on unpkg and jsDelivr, with the SDK bundled in a
  chunk it loads itself, so the install is one `<script type="module">` tag
  plus one element. The same entry defines every widget.
- Connect only when the widget scrolls near the viewport; release the
  connection when the element leaves the DOM. The counter, the presence
  strip and annotations are the exceptions: they connect once the page is
  idle, wherever they sit, since they count page loads and readers or pin
  notes over the whole page.
- Inherit the host page's font and colors; adapt to light and dark.

### Non-Goals

- Login or verified identity. Visitors are anonymous; the data model leaves an
  `author` object so a provider can be added later.
- Moderation, spam filtering, threading, Markdown, or editing.
- Unique-visitor counts or analytics such as referrers and history.
- Cursors pinned to page content (DOM ranges, selectors), notes pinned to
  text ranges, chat, or presence ink that stays. Cursors are relative to one
  element, notes follow the box of the element they were pinned on (an id or
  a path selector), and presence ink fades within seconds; stored sketches
  belong to annotations.
- Dashboard integration (snippet generation) and pricing.
- A React wrapper or framework-specific bindings.

## Design

### Install

```html
<script type="module"
  src="https://cdn.jsdelivr.net/npm/@yorkie-js/widgets@<version>/dist/yorkie-js-widgets.js"></script>
<yorkie-comments api-key="PUBLIC_API_KEY"></yorkie-comments>
```

| Attribute | Default | Meaning |
|-----------|---------|---------|
| `api-key` | required for the default `rpc-addr` | Public API key of the Yorkie project |
| `rpc-addr` | `https://api.yorkie.dev` | Yorkie API address; a self-hosted server may run without keys |
| `document-key` | derived from the page location | Yorkie document key for this thread |
| `theme` | `auto` | `light` or `dark` forces the board's scheme; `auto` reads the host's ground and text color |

Without `api-key` and `rpc-addr` the widget shows a setup message instead of
the thread. Attributes are read when the widget connects; if `api-key`,
`rpc-addr` or `document-key` appear after the setup message is shown (a
framework setting them late), the widget leaves it and connects.

The derived key is `comments-` plus `location.host + location.pathname`
normalized, with characters outside `[a-zA-Z0-9-._~]` replaced by `-` and
trailing `-` trimmed, then `-` and an 8-digit hash of the normalized host and
path, the whole cut to 120 characters. Normalizing lets URLs that reach one
page share a thread:

- The host is lowercased; the port is kept.
- Percent-escapes take one form (RFC 3986 section 6.2.2): escapes of
  unreserved characters are decoded (`%7e` becomes `~`) and the rest are
  uppercased (`%2f` becomes `%2F`). `%2F` is never decoded, so `/a%2Fb` and
  `/a/b` stay apart. Malformed escapes such as `%zz` are kept as they are.
- Trailing slashes are dropped, then a last `index.html` or `index.htm`
  segment (in any case) and the slashes before it. So `/blog`, `/blog/`,
  `/blog/index.html` and `/blog/index.html/` share a thread, and the root
  path is empty.

The path's case is kept, since servers may treat `/Post` and `/post` as two
pages. The replacement alone would merge `/2024/post` and `/2024-post`; the
hash keeps them apart and keeps long paths unique after the cut. Query strings
and hashes are ignored so one page has one thread. Pages that need a stricter
or looser rule, such as pages told apart by query string or pages with a
canonical URL, set `document-key`.

### Data model

One Yorkie document per thread. Each comment sits directly on the root under
its own key:

```ts
type CommentsRoot = {
  [key: `c_${string}`]: {       // `c_` + the comment id
    id: string;                 // random, assigned by the author
    author: { id: string; name: string };
    body: string;               // plain text, at most 2,000 characters
    createdAt: number;          // epoch ms, author clock (stored as a Long)
    reactions: { [emoji: string]: { [authorId: string]: true } };
  };
};
```

- No shared container is ever created. An earlier draft kept an array under
  `root.comments`, created by the first post; two first posts at once each
  created the array, last writer won, and one comment was lost. Distinct
  keys merge, so concurrent first comments both survive. A visitor who only
  reads still never writes.
- The UI orders by `createdAt`, newest first, then by id so every reader
  sees the same order. An author whose clock runs fast stays above later
  comments until real time catches up, and their time shows as now
  meanwhile; clamping the sort key to each reader's clock would break the
  shared order.
- `createdAt` exceeds int32, so it is written as a bigint (a Yorkie Long) and
  read back with `Number()`. A time outside what a `Date` holds
  (|t| > 8.64e15) reads as unknown and renders with no time tiles.
- Deleting removes the key. The UI drops the row with no tombstone.
- Reactions are a per-emoji map keyed by author id, so concurrent toggles from
  different visitors merge without double counting. The four emoji maps are
  created with the comment: if the first reaction created `reactions[emoji]`,
  two first reactions at once would each set the key and one would be lost.
- The fixed reaction set is 👍 🎉 ❤️ 👀.
- Anyone with the API key can write anything. Reading is defensive: an entry
  that is not an object with string `id` (matching its key), `author.id`,
  `author.name` and `body` and a numeric `createdAt` is skipped, names and
  bodies get the same length caps and unsafe-character filter as on write,
  and a malformed entry never stops the rest of the thread from rendering.

### Reading now

A Yorkie Channel derived from the document key counts live sessions
(`Channel.getSessionCount()`). Channels exist for exactly this and cost less
than document presence. The channel key is `readers-` plus the document key
with `.` replaced by `-`, then `-` and a hash of the document key, cut to 120
characters: a client keeps one attachment per key across documents and
channels, so the channel cannot reuse the document key; channel keys use `.`
as a path separator; and the hash keeps `a.b` and `a-b` apart and lets a
120-character document key fit.

A closed tab or a reload is not subtracted at once. On `pagehide` the widget
deactivates with `keepalive`, but channel sessions live only in the server's
memory: the SDK's channel detach sends no RPC (see `channel-refresh-only.md`)
and `DeactivateClient` does not touch them. The server drops a session when
its TTL (15 s by default, per project) lapses, on a sweep every 10 s, so a
closed tab can count for up to about 25 s and a reload counts twice in that
window. The widget cannot shorten this through the SDK; a sharper drop needs
a leave hint in the SDK and server, which that design turned down.

### Long threads

The list renders the newest 50 comments. Below them, "Show N older comments"
reveals the next 50 and moves keyboard focus to the first row it added. New
comments land at the top and widen the window, so a row the reader already
sees stays put. The window stops widening at 200 rows, or at its current size
if the reader opened older pages past that. From then on, a new comment that
does not fit moves the oldest visible row behind "Show older". A bulk write
fills the window newest first: with 50 rows showing and 160 new comments in
one render, the window grows to 200, all 160 new comments show, and the 10
oldest rows that were showing move behind the button. The board's count is
the whole thread.

### Identity

`localStorage["yorkie-widgets:identity"] = { id, name }`, created on the first
post or reaction. It lets a visitor delete their own comments in this browser. It is a
convenience, not security: anyone with the API key can write the document.
The README says so. Widgets reread it on `storage` events so open tabs
converge on one identity. Two tabs that post a first comment at the same
moment can still each create one; the later write wins storage, and the
earlier tab's comments stop showing Delete there. That is accepted.

### Element lifecycle

1. `connectedCallback`: render the shell from attributes, start an
   `IntersectionObserver` (rootMargin 200px), and when the browser is idle
   start loading the SDK chunk (`import('./sdk')`), so the scroll-time
   connect does not wait for a second round trip.
2. On first intersection: await the chunk, activate a client, attach the
   document (realtime sync) and the channel, render, subscribe.
3. Remote changes re-render the list; local posts render at once as pending
   (dashed rule) and turn synced once the change is pushed.
4. `disconnectedCallback`: detach, deactivate, disconnect observers. A move
   within the page keeps the connection. On `pagehide` the client deactivates
   with `keepalive`, and a page restored from the back/forward cache
   reconnects if it was connected; otherwise it keeps waiting to near the
   viewport.
5. A later change to `api-key`, `rpc-addr` or `document-key` drops the
   thread and connects again, so a framework that reuses the element on
   another route never posts to the old page's thread. A derived key is not
   re-derived on `pushState`; single-page apps set `document-key`.
6. A server-refused write parks the document in the SDK. The widget puts
   unsaved comments back in the composer and attaches again, which drops
   the refused change.

All UI lives in an open Shadow DOM. Text is set with `textContent`, never
HTML, so comment bodies cannot inject markup.

### Visual direction

A slim split-flap "arrivals board" strip carries the counts; the list inherits the
host. While the visitor is alone with an empty thread the strip folds to a
hairline with the live dot and status, and it opens to the full board once a
second reader or the first comment arrives. Board colors are CSS custom
properties (`--yorkie-board-bg`, ...) so a host can retheme it. The widget
caps its width at `--yorkie-max-width` (50rem) for pages with no column of
their own and keeps 2.5em above itself, except right under an author's
heading. The full system is in `packages/widgets/DESIGN.md`.

### Counter widget

```html
<yorkie-counter api-key="PUBLIC_API_KEY"></yorkie-counter>
```

The counter loads from the same script tag as comments. It is compact and
inline: sized to its content, with no form and no list.

**Attributes.** `api-key`, `rpc-addr`, `document-key` and `theme` mean what
they mean for comments, and the counter behaves the same way around them: the
setup message when neither `api-key` nor `rpc-addr` is set, a message for an
invalid `document-key`, releasing on removal, `pagehide` and `pageshow`, and
reconnecting when an attribute changes. The one difference is when it
connects: as soon as it is in the document, once the page is idle
(`requestIdleCallback`, 3-second timeout), not within 200px of the viewport.
A view counter must count page loads, not scrolls; a counter in a footer
would otherwise miss every reader who leaves without scrolling. The cost is
that every page load opens the counter's two streams, read or not. Waiting
for idle rather than connecting at once keeps the SDK chunk and the
connection out of the host page's own loading. `WidgetHooks.eager` selects
this in the shared core; comments keep the lazy connect. The derived key uses the same normalization and hash with the prefix
`views-` instead of `comments-` (`deriveDocumentKey(location, 'views-')`).
The prefix is a parameter that defaults to `comments-`, so live threads keep
their keys. A page with both widgets uses two documents; an explicit
`document-key` copied from comments to the counter would put `views` into
the comments document, so the README warns against sharing a key.

**Data model.** One document per page:

```ts
type ViewsRoot = { views?: Counter };   // Counter(Int)
```

- The document is attached with `disablePresence: true`; the counter never
  uses presence.
- Each page load counts once per document key. After the first successful
  attach in this page load, the widget increments `root.views` by 1, creating
  `new Counter(0)` first if it is absent. A module-level set of counted keys
  keeps reconnects (Try again, a back/forward cache restore, an attribute
  changed back, recovery from a refused write or an epoch mismatch) and a
  second element with the same key from counting again. A full reload counts
  again: these are page views.
- The increment is at most once. A refused increment is not retried.
- Two first visitors who both find `views` absent each create it; the last
  writer wins and one view is lost. This is accepted. Comments avoid shared
  containers because a lost write there is a visitor's comment; here it is a
  count off by one, and only for the very first concurrent views. After the
  counter exists, increments merge.
- Reading is defensive, since anyone with the public key can write anything.
  If `root.views` is present but is not a Counter, the count is unknown
  (dash tiles) and the widget neither increments nor overwrites it. A
  negative value shows as 0.
- The document syncs over the default watch stream, so the count ticks up
  live as other visitors load the page.

**Page views, not unique visitors.** A `DedupCounter` could count distinct
actors, but its actor ids are supplied by the client, so anyone can send new
ones and inflate the count (yorkie#2289). A unique count that anyone can
inflate would look more exact than it is. The widget counts page views and
the README says so.

**Reading now.** The same mechanism as comments: a channel keyed
`channelKeyFor(documentKey)`, shown as `Math.max(1, count)`. Since the
counter's document key differs from the comments key, a page with both
widgets has two channels. Their counts can differ, for example while the
comments widget further down the page has not connected yet.

**Display.** The board strip from `packages/widgets/DESIGN.md` (board ink,
flap tiles, the amber live dot): `● Reading now [ ][3]  Views [1][2][4][8]`
plus status.

- Views show every digit in at least two tiles, up to 999,999; a count of
  one digit leaves the first tile blank (`[ ][3]`), not a zero. A blank that
  gains a digit flips; a tile that empties goes blank. From 1,000,000 the
  tiles are compact: `1.2M`, `12M`, `120M`, `1.2B`, with one decimal under
  10. Compact values are truncated, not rounded, so they never overstate.
- Screen-reader text gives the full number with en-US grouping:
  "1,234,567 views.", "1 view.", "3 reading now."
- An unknown count shows `–` tiles. Status text and Try again work as in
  comments.
- Count changes are not announced in a live region, since the reading-now
  count churns. Only status changes are announced.

### Presence widget

```html
<yorkie-presence api-key="PUBLIC_API_KEY"></yorkie-presence>
<yorkie-presence api-key="PUBLIC_API_KEY" cursors ink area="main"></yorkie-presence>
```

The presence widget shows who is on the page right now. It loads from the
same script tag as the other two. The strip is always on; cursors and ink
are opt-in by the host.

**Attributes.** `api-key`, `rpc-addr`, `document-key` and `theme` work as
for the other widgets. The derived key uses the prefix `presence-`. Three
more:

| Attribute | Default | Meaning |
|-----------|---------|---------|
| `cursors` | off | Show other visitors' cursors over `area` and share yours |
| `ink` | off | Add a draw toggle for short-lived fading strokes; needs `cursors` |
| `area` | `body` | CSS selector of the element that cursor and ink positions are relative to |

**The strip.** A compact board strip: `● HERE NOW [ ][3]`, up to five avatar
dots (a colored circle with the initial of the visitor's name), and `+K` for
the rest. The local visitor comes first, marked as you; screen readers hear
"You and 2 others are here." Names show as a tooltip and, when there are
few, in the screen-reader text. The count is the number of presences in the
document, at least 1.

**Identity.** A random friendly name ("Amber Otter") and a color from a fixed
palette, made once per browser and kept in `localStorage` under a key of its
own. It is never the comments name and never anything that tracks. Each
color is checked for contrast against the board.

**Data path: document presence, not a Channel.** The widget's document has
presence enabled, unlike the counter's. Each visitor's presence is:

```ts
type Presence = {
  name: string;
  color: string;
  cursor: { x: number; y: number } | null;   // 0..10000
  ink: { points: number[] } | null;           // x, y pairs, 0..10000
};
```

The document root stays `{}`; nothing but presence is ever written. A Channel
does not fit:

- A Channel carries only a session count and broadcasts. It keeps no data
  per session, so names, colors and cursors would have to be rebuilt from
  broadcasts.
- Each Broadcast does a MongoDB read on the server. A cursor update every
  80 ms from every visitor would turn into a stream of database reads.
- Changes that touch only presence stay in the server's memory cache; they
  are not written to MongoDB.
- Presence gives join and leave events, and a visitor who arrives late gets
  everyone's current state on attach. With broadcasts, both would need a
  protocol of their own.

The widget opens no "reading now" channel: the presences already give the
count. The shared core has a hook to skip its channel.

**Coordinates.** `x` and `y` are integers from 0 to 10000, the fraction of
the `area` element's width and height, quantized like
`examples/simultaneous-cursors`. Two visitors with different window widths
see a cursor in the same relative spot of `area`. On a page whose text
reflows with width, that spot may sit over different words. Anchoring
cursors to content (an element and an offset in it) would fix this and is a
possible later step.

**Finding `area`.** The selector is looked up when the overlay starts and
again whenever the element it found leaves the page (a single-page app
that replaces its main) or nothing matched: on each placement (resize,
scroll, a body resize) and on pointer moves at most every 250 ms. While
nothing matches, the widget sends no cursor and draws none. Falling back
to `<body>` would be worse than nothing: visitors whose cursors are
relative to different elements would misplace each other.

Cursors and ink track the window's scroll. An `area` inside a nested
scroller drifts when that scroller scrolls; the area should sit in the
page's main scroll. Following every scrollable ancestor is left out until a
page needs it.

**Sending.** The cursor is sent only while the pointer is over `area`. It is
`null` otherwise: on `pointerleave`, when the tab is hidden, after 5 s
without movement, and while Quiet is on. A rAF loop sends at most one
presence update every 80 ms. Moves below a small threshold are held back,
not dropped, and the exact position is sent once the pointer has rested
for 100 ms. The example sends every 40 ms; on a public page every visitor
pays for every update, so the widget halves the rate and leans on smoothing
to hide it. Touch screens and other coarse pointers
(`matchMedia('(pointer: coarse)')`) never send cursors or ink. They have no
hover, so a "cursor" would only be the last tap. They still see other
visitors' cursors.

**Smoothing.** Watch events reach clients in batches of about 100 ms, so raw
positions jump. Each remote cursor runs the example's critically damped
spring (`stiffness = 480`, `damping = 2 * sqrt(stiffness)`, step capped at
1/30 s) in its own rAF loop, writes `transform`, and stops when it settles.
A cursor snaps without animation when it jumps more than 25% of the area's
diagonal, when it reappears after being `null`, and always under
`prefers-reduced-motion`. A spring adds no delay of its own, unlike
interpolation that waits for the next point.

**Drawing cursors.** Cursors draw in a page overlay outside the widget's box:
a separate host element appended to `document.body` with its own shadow
root, `pointer-events: none` and `aria-hidden="true"`, kept over `area`'s
rect by a `ResizeObserver` and scroll and resize listeners. Its z-index is
2147483000 unless the page sets `--yorkie-overlay-z-index` on the widget
element or an ancestor, read at each placement, so a sticky header can
cover cursors scrolling under it. A cursor is a
small arrow in the visitor's color with a name tag. At most 8 remote
cursors are drawn, the most recently updated. The local visitor's cursor is
never drawn: the real pointer is already there (yorkie-js-sdk#1547). The
overlay goes away with the widget.

**Quiet.** When `cursors` is on, the strip has a Quiet toggle. It stops
sending and hides other visitors' cursors, and the choice is kept per
browser. Live cursors on a page meant for reading can distract; the host
opts in, and each visitor can still opt out.

**Ink.** With `ink`, the strip has a draw toggle. In draw mode a capture
layer over `area` takes pointer events (`touch-action: none` only while
drawing), the cursor becomes a pen, and Escape or the toggle leaves. Outside
draw mode the page behaves as usual, so text selection is untouched. Over
the widget's own box the capture layer lets pointer events through, so the
strip's toggles work while drawing even when the strip sits inside `area`.
A press there with no hover before it (a pen tap) is handed to the toggle
under it. Raising the widget above the layer was rejected: a host's
stacking context can hold it below any z-index. A stroke ends on
`pointerup`, `pointercancel`, `lostpointercapture`, or a window `pointerup`
or `blur`, so a release the layer misses does not keep the loop running.

- The stroke is sent whole in presence. The sender's rAF loop trims points
  older than 1.5 s, so the tail eats itself as a fade. A stroke holds at most
  256 points (oldest dropped), quantized to 0..10000.
- Sending the whole stroke with a size bound, not deltas, follows the
  cursors-ink lesson (yorkie-js-sdk#1540): state a receiver must not lose is
  sent whole. A receiver that misses an update still draws the right stroke
  on the next one.
- Ink is never written to the document root and never stored.
- Receivers draw strokes on a HiDPI canvas in the overlay with quadratic
  midpoint curves, in the sender's color, with a slight alpha taper toward
  the tail. Only a page with `ink` draws peers' ink; a cursors-only page
  shows cursors only.
- A peer's stroke unchanged for 3 s is dropped (a stalled or hostile
  sender) and stays dropped until it changes, though every presence event
  carries it again. The local stroke is drawn from pointer events, not from our own
  presence, so it has no lag.

**Lifecycle.** The widget connects once the page is idle, like the counter
(`eager`). A presence strip often sits in a header, and it must count
readers who never scroll. The cost is one stream per page load. The overlay
and ink code may load in a lazy chunk to keep the entry small; the target
is about 6 KB gzip of entry growth.

**Prior art.**

- perfect-cursors interpolates along a spline, which delays each cursor by
  one send interval. The spring here follows without that delay.
- Liveblocks' post on animating multiplayer cursors walks through CSS
  transitions, springs and spline interpolation. Its point holds here: at
  low send rates, cursors need smoothing on the receiver.
- tldraw's laser fades a whole session's strokes together; Excalidraw's
  laser fades a trail. The tail-eating fade is closer to Excalidraw and
  matches the example.
- cursor-party, a drop-in cursors script for any site, has a Quiet Mode. The
  Quiet toggle follows it.
- Matt Webb wrote about running cursor-party on his blog: cursors can
  distract from reading, and most of the time a page is empty. So cursors
  are opt-in, and the always-on part is a small strip that works for one
  reader too.

### Annotations widget

```html
<yorkie-annotations api-key="PUBLIC_API_KEY" area="main"></yorkie-annotations>
```

Annotations are for reviewing a deployed page with other people. A visitor
pins a note to a spot of the page; a note is a text, a sketch or both.
Everyone with the page open sees the sketch grow while it is drawn, the
posted note at once, and its replies and Resolve. The widget generalizes
`examples/react-drawing-comment` (sketch, comment, replay) to any page.

**Attributes.** `api-key`, `rpc-addr`, `document-key` and `theme` as for the
other widgets; the derived key uses the prefix `annotations-`. `area` is the
CSS selector of the element notes are pinned over (`body` by default), with
presence's semantics: looked up again when it is missing or replaced, no
fallback to the body, `--yorkie-overlay-z-index` on the element.

**The strip.** `● NOTES [ ][3] OPEN` with an Annotate toggle and a Hide
notes toggle. The count is a button to the next open note (Shift for the
previous), through the layer's `openNext`, which shows hidden notes first.
While annotating, a pen chip shows the current pen and opens a popover with
four palette colors, three sizes (2, 4, 8 px) and an eraser for strokes not
posted yet, and a caption hangs under the strip until the first stroke or
pin. The caption and the popover hang over the page, out of its flow: a
line pushed into the page would move `area` under the pen (the first
version did, by 25 px on the dev page), and notes drawn meanwhile would
land off by that much. On coarse pointers the toggle reads Pin, then Done,
and the pen chip shows too, its popover starting with Pin only. Screen readers hear "3 open notes, 2 resolved."

**Data model.** One root key per note, like comments:

```ts
type Root = { [key: `n_${string}`]: Note };
type Note = {
  author: string;        // browser-local id, from comments' identity
  name: string;
  color: string;         // presence palette
  text: string;          // ≤ 2000 characters, cleaned like a comment body
  createdAt: bigint;     // ms, a Yorkie Long
  x: number; y: number;  // spot, 0..100000 of area width and height
  w: number;             // area width in CSS px when drawn
  anchor?: {             // the element it was pinned on, when one was found
    sel: string;         // "#id" or ":scope > tag:nth-of-type(n) > ...", ≤ 8 steps, ≤ 300 chars
    fx: number; fy: number; // the spot as a fraction of the element's box, 0..100000
    h?: number;          // area height in CSS px when drawn, like w
    k?: number;          // path selectors only: 31-bit hash of the element's tag and opening text
  };
  strokes: Array<{
    color: string; size: number;
    points: string;      // "x0,y0,x1,y1,...", 0..100000
    dts: string;         // ms before each point; the first is the pause
  }>;                    // ≤ 40 strokes, ≤ 4000 points per note
  replies: { [id: string]: Reply };
  resolved: boolean;
  resolvedBy?: { id: string; name: string };  // while resolved
  resolvedAt?: bigint;   // ms, while resolved
};
```

- Root keys, not `root.notes[id]`: no container is created concurrently, so
  two first notes both survive, as the comments task found.
- Positions are integers from 0 to 100000, ten times presence's resolution:
  a stored sketch on a 2000px canvas keeps sub-pixel steps. Pen sizes are
  CSS pixels, not scaled with the area.
- Points and timings are comma strings, not arrays of numbers. A posted
  sketch never changes, and one string element per stroke keeps the CRDT at
  a few elements per stroke instead of thousands.
- `w` lets a viewer tell that the area has another width than when the note
  was drawn: past 10% a note placed by its area fractions (no anchor, or its
  element is gone) is dashed and the card says the sketch may not line up. Notes are never hidden for drifting, and
  an anchored note is never dashed.
- Resolve is a field anyone can set; it also records `resolvedBy` (the
  resolver's browser-local id and name) and `resolvedAt`, and reopening
  deletes both, so a later resolve never shows an earlier resolver. The id
  is attribution only, and lets the author's other tabs skip announcing
  their own resolve. Delete removes the key, author only, checked by the
  browser-local id as in comments.

**Anchoring.** On post, `document.elementsFromPoint` at the note's spot (a
sketch's top-right corner) gives the stack under it. The widget's own
elements, elements outside `area` and plain `display: inline` boxes, which
wrap, are skipped; the note climbs to the nearest ancestor with a non-empty
box around the spot and a selector that fits. The selector is `#id` (escaped,
unique inside `area`) or `[#id | :scope] > tag:nth-of-type(n) > ...`, at most
8 steps and 300 characters, and is checked to find the element again before
it is written. A pin in a gap with only `area` under it, or off screen when
its spot is set, gets no anchor. The anchor is taken when the spot is set,
while it can be hit-tested, so a spot that scrolls off screen while the
visitor types still posts anchored. On render, the selector is looked up in
`area` and the spot goes to (`fx`, `fy`) of the element's box; a sketch is
drawn at its stored size (`w` by `h`) and translated, never scaled, and a
note without `h` is drawn at the current area scale, still translated.

A path selector names an element by position, so a paragraph inserted before
it moves `nth-of-type` onto its neighbor. Path anchors therefore carry `k`,
an FNV-1a hash of the element's tag and the first 80 characters of its
text, kept to 31 bits so it is a non-negative int32 (Yorkie reads a number
past int32 back as a bigint); when the element a path finds hashes differently, its same-tag
siblings (at most 64) are searched for `k`, and no match means fall back.
An `id` anchor has no `k`, so its text may change. The fallback, for no
element, no box, an unsafe selector or a hash found nowhere, is the area
fractions, with the dashed marker and the card notice when the width
differs.

Anyone with the key writes the anchor, so the reader drops one whose `sel` is
not a string of at most 300 characters or whose fractions are not finite and
in range (an unusable `h` or `k` is dropped alone), and lookup runs only
selectors of exactly the shape the writer builds (`isSafeSelector`), in a
try/catch. The shape starts with `:scope` or `#id`, with hex escapes ending
in a space as `CSS.escape` writes them, then `nth-of-type` steps: `:has(`,
descendant combinators, more than 8 combinators, over-long selectors and
syntax errors never reach `querySelector`. Every placed frame recomputes
every placement, but a scroll frame only reads boxes: the elements found are
kept, and selectors are looked up again only after an element is added or
removed in `area`, or when the notes change. A MutationObserver on `area`
(`childList`, `subtree`) and a ResizeObserver on the anchored elements queue
the one placement per frame, and both disconnect on destroy.

**Drafts in presence.** An unposted sketch travels in presence, as
`{ name, color, draft: { x, y, strokes } | null }`, sent whole at most every
80 ms from the frame loop, like presence ink (#1540: state a receiver must
not lose is sent whole). Others see it grow with "Name is annotating"
beside it. A draft is never stored: it vanishes when the visitor discards
it or leaves. Posting writes the note and sets `draft: null` in the same
`doc.update`, so no viewer sees the draft and the note together or neither.
The widget opens no channel; presence carries everything live.

**The layer.** A host on `document.body` with its own shadow root, kept over
`area` (`AreaLayer`, the placement logic of the presence overlay, extracted).
It holds one viewport canvas for every sketch, sized only while there is a
sketch to draw and clipped to `area`; numbered marker buttons in a list, in
note order, filled with the color of the note's first stroke (a pin keeps the
author's) and collapsed to a 12px hollow dot while resolved, full size again
on hover, focus or an open card; while annotating, a capture layer that lets the widget's strip
through; and two non-modal dialogs, the note card and the compose card. The
layer, the cards and the model are a lazy chunk loaded once the widget
connects.

**Replay.** Each point carries the delay before it, so Replay redraws the
sketch at the pace it was drawn. Pauses between strokes are capped at
600 ms and single deltas at 1 s, so a sketch drawn over lunch replays in
seconds. Replay is hidden under `prefers-reduced-motion`.

**Input.** A fine pointer draws on drag. On touch, annotate mode starts as
Pin only: a tap pins and a drag scrolls the page. A color, size or the eraser
picked in the pen popover, whose first item is Pin only, turns drawing on:
one-finger drags draw, a tap still pins, and the capture surface takes
`touch-action: none` only then. Done resets to Pin only, and mode switches
are announced. A second finger cancels the stroke or tap in progress and
nothing draws until every finger is up, while a pen stroke continues under a
palm; a touch `pointercancel` discards the stroke, and a tap may roll 10px
before it is a drag. A touch stroke opens the compose card without focusing
its text, so the keyboard stays down; a tap pin focuses it. The encoder and
limits are the mouse's. While annotating, the capture
surface over `area` has the strip, its caption and its pen popover cut out
of it (an even-odd `clip-path` polygon, placed each frame the layer is
placed), so they take hover and clicks natively wherever they sit over the
area. A mouse press that moves less than 4 px is a click: on an empty draft it
drops a pin for a text-only note, drawn dashed until posted; on a sketch
it adds a dot. Points closer than 2 px are skipped. The eraser removes
whole strokes of the unposted draft within 8 px; Cmd/Ctrl+Z takes the
draft's last stroke off and Shift puts it back, both sent to presence. From
the keyboard, turning Annotate on focuses the capture layer, where the
arrow keys move a pin (10 px, 50 px with Shift) that starts in the middle
of the visible part of `area`, and Enter drops it. Posting keeps annotate
mode on. Escape closes an open card; else, on an empty pin, discards it;
on a sketch or text, arms the discard, and a second Escape within 4 s
discards; else it leaves annotate mode. It is taken only from the layer or
the strip, after the host: Escape in the host's own fields and dialogs
stays theirs, and the pen popover takes its own Escape first. From the
bare page it also closes an open card (Safari does not focus a clicked
marker) or, while annotating, discards or arms; a draft kept after leaving
annotate mode is never discarded by an Escape meant for a host overlay.

**Cards.** A card avoids its sketch and every box of the strip (the strip,
the caption, the pen popover), trying the side nearer its marker first. The
note card steps through open notes (`openNext`), shows "Resolved by Ana ·
12:04", and asks a reply's name only while the browser has none saved.

**Announcements.** New notes from others; to an author, replies from
others and a resolve or reopen made elsewhere, never their own changes,
including a resolve by the same identity in another tab, and never on the
first render.

**Recovery.** A refused write or an epoch mismatch re-attaches once, as
the counter does. Posts are tracked by their change's client sequence
until the checkpoint passes them; the last one the server never stored
comes back as the draft, never over a sketch in progress, and the
announcement says how many were lost.

**Reading.** Anyone with the key can write anything, so `readNotes` never
throws and re-applies every write-time cap: ids must match the identity id
pattern, text is cleaned like a comment body, colors only from the palette,
sizes only the three, coordinates clamped, point strings cut before they
are split, at most 40 strokes and 4000 points, and only the newest 200
notes and 100 replies per note are rendered. Numbers count every valid
note, so the newest keep theirs when older ones fall out. Decoded strokes
are cached per note and string, since a posted sketch never changes.

### Risks and Mitigation

| Risk | Mitigation |
|------|------------|
| Public key lets anyone write any thread | Project Allowed Origins plus per-document limits on the server; document the trust model. Origin can be forged off-browser, so limits matter more than origin checks |
| Abuse floods a thread | Body and name length caps in the widget; server-side document size limit |
| Bundle includes the whole SDK | The entry (103 KB, 30.2 KB gzip, all three elements; 24.3 KB gzip before presence; the cursor and ink overlay is a lazy 8 KB gzip chunk) renders the shells with no SDK; a hashed chunk with the SDK (832 KB, 205 KB gzip, via deep imports that skip devtools and the global) loads at idle, and the presence overlay (21 KB, 6.7 KB gzip) loads only once `cursors` is on. First build was one 876 KB file, 218 KB gzip |
| A CDN range URL mixes releases | The entry imports its chunk by relative, hashed name; the README tells hosts to pin an exact version |
| jsDelivr's bare package URL serves the entry from the package's parent directory, so the chunk 404s | The README tells hosts to keep the full `/dist/yorkie-js-widgets.js` path |
| A hostile writer stores garbage in the thread | Readers validate every entry, skip what does not parse, and re-apply the write-time caps, which also keep four combining marks per character so text cannot paint over the page; live arrivals widen the list to 200 rows at most |
| Host CSS leaks in or widget CSS leaks out | Shadow DOM; only inherited properties (font, color) cross on purpose |
| A hostile client writes any presence (huge names, foreign colors, odd coordinates, endless ink) | Every peer goes through `readPeer`: names cleaned and capped like comment names, colors only from the palette, coordinates clamped to 0..10000, ink read from its newest 256 points only, anything else null; a peer's ink that stops changing is dropped after 3 s; presences that are not objects are skipped |
| Live cursors distract readers or crowd the page | Cursors and ink are host opt-in; visitors get a Quiet toggle; at most 8 cursors draw; coarse pointers never send |
| Anyone with the public key can inflate, reset or replace the view count | The count is a page-view count, not an audited number, and the README says so. A value that is not a Counter shows as unknown and is never overwritten; a negative value shows as 0 |
| Annotations: anyone with the key can post, resolve or flood notes | The README says so; limits are enforced on write and again on read (2000 characters, 40 strokes, 4000 points, 200 notes, 100 replies), so a flooded page stays usable. Only the server's size limits stop a flood from being stored |
| Annotations: a sketch lands on the wrong content after a reflow or a redeploy | A note follows the element it was pinned on (`#id`, or a path with a text hash so an inserted sibling does not retarget it). Without an element it falls back to area fractions plus the drawn width, where a viewer past 10% off sees a dashed marker and a note on the card. The README lists what still falls back: an edited path-anchored element, a pin in a gap, an element deeper than 8 steps, reflowed text under a sketch |
| Annotations: a hostile selector throws or hangs the page | Only the shape the writer builds is looked up (`isSafeSelector`): a `:scope` or `#id` root, `nth-of-type` steps, at most 8 combinators and 300 characters, in a try/catch; anything else counts as no anchor |
| Annotations: a page that mutates every frame costs every viewer | Re-placement runs at most once a frame; scroll frames only read boxes, and only a DOM change or a changed note looks selectors up again, at most 200 of them, the render cap |
| Annotations: a long sketch costs every viewer | Points stored as strings, one element per stroke; strokes decoded once per note; the canvas draws only sketches on screen and is released when there are none |
| Annotations: the entry grows | The element and its strip (pen chip and popover, caption, author announcements) add about 11 KB gzip to the entry (144 KB, 41.5 KB gzip with all four); the layer, cards, anchoring and model are a lazy chunk (95 KB, 27.5 KB gzip) loaded only when the widget connects |

### Design Decisions

| Decision | Reason |
|----------|--------|
| Package in this monorepo | Versions and releases with the SDK; same CDN fields as `@yorkie-js/react` |
| SDK bundled, in a lazy chunk | Keeps the install to one tag while the first render costs about 41 KB gzip with all four elements |
| Channel for the reader count | Purpose-built session counting, lighter than presence |
| One root key per comment | No container is created concurrently, so two first comments both survive |
| Reactions as `emoji → {authorId: true}` | Concurrent toggles merge without duplicates |
| No tombstones for deleted comments | One message per row; nothing to moderate yet |
| Counter key prefix `views-` | Existing threads keep their `comments-` keys, and the two widgets on one page never share a document |
| Counter connects at idle, not near the viewport | A view counter counts page loads; a lazy one in a footer misses readers who never scroll. Costs two streams per page load |
| One `Counter` at `root.views`, created by the first view | Increments merge; the only race is the very first concurrent views, which costs one count, not a visitor's content |
| Count once per page load and key | Reconnects and a second element do not inflate the count; a reload counts, as a page view should |
| Increment at most once | A retried increment could count one view twice |
| Page views, not unique visitors | `DedupCounter` actor ids are client-supplied and spoofable (yorkie#2289) |
| Compact faces truncate | The board never shows more views than there are |
| Presence: document presence, not a Channel | Channels carry only a count and broadcasts; each Broadcast reads MongoDB; presence-only changes stay in the server's memory cache; join, leave and late joiners come with presence |
| Presence: no "reading now" channel | The document's presences already give the count |
| Presence: coordinates relative to `area`, 0..10000 | Same spot of the area across window sizes; small integers. Drifts on reflowing text; anchoring to content can come later |
| Presence: spring per cursor, from the example | Events arrive in ~100 ms batches; a spring smooths them without the extra interval of delay a spline adds |
| Presence: send every 80 ms, not 40 ms | Every visitor pays for every update on a public page; the spring hides the lower rate |
| Presence: snap on big jumps, reappearance and reduced motion | A long glide across the page is noise; reduced motion means no glide |
| Presence: cursors and ink are host opt-in, with Quiet for visitors | Cursors can distract from reading; the host decides, and each visitor can still turn them off |
| Presence: ink only in draw mode | Text selection and clicks on the page stay untouched |
| Presence: stroke sent whole, trimmed to 1.5 s, at most 256 points | A receiver that misses an update still draws the right stroke (#1540); the size stays bounded |
| Presence: ink never stored | It is a gesture, not content |
| Presence: coarse pointers do not send | Touch has no hover; a cursor would only be the last tap |
| Presence: at most 8 cursors drawn | A busy page stays readable |
| Presence: connects at idle | A strip in a header must count readers who never scroll |
| Annotations: one root key per note (`n_<id>`) | As with comments, two first notes both survive; no container is created concurrently |
| Annotations: positions 0..100000 of `area`, plus its width when drawn | The fallback for a note with no anchor or whose element is gone: holds for fixed layouts across window sizes, and the stored width lets a viewer see when a sketch may have drifted instead of trusting it silently |
| Annotations: anchor to the element under the spot, as fractions of its box | The note follows its element through a reflow or a redeploy; a sketch keeps its drawn size and moves with the element. Area fractions stay as the fallback |
| Annotations: path anchors carry a hash of the element's opening text | An inserted sibling shifts `nth-of-type` onto its neighbor; the hash finds the right sibling again, and a mismatch falls back instead of pinning to the wrong content. Costs: an edit to those 80 characters falls back |
| Annotations: only `#id` and `nth-of-type` paths, at most 8 steps | Anyone with the key writes the selector; this shape cannot throw or hang and finds the element again before it is written |
| Annotations: points and timings as comma strings | A posted sketch never changes; one string per stroke keeps the document small |
| Annotations: the unposted sketch in presence, posted in one update with `draft: null` | Others watch it grow, nothing is stored until Post, and the switch from draft to note is atomic |
| Annotations: identity shared with comments | One name per browser; the comments id already lets a visitor delete their own content |
| Annotations: touch starts as Pin only; a pen tool turns drawing on | Touch drawing fights scrolling, so the page scrolls until the visitor picks a tool in the pen popover; a second finger cancels the stroke so a pinch never draws |
| Annotations: marker colored by the note's first stroke | The marker reads as part of its sketch; a pin has no stroke and keeps the author's color, and the card and label still name the author |
| Annotations: resolved notes collapse to a hollow dot, sketch hidden | The history stays findable without crowding the page; hover, focus or an open card gives the full marker back |

## Alternatives Considered

| Alternative | Why not |
|-------------|---------|
| Separate repository | Release would drift from the SDK; Dashboard only needs a published URL |
| Lit | Adds a dependency for one element |
| Document presence for the count (comments, counter) | Heavier than a channel and couples the count to document attach |
| GitHub login in the first release | Needs an OAuth app and a token exchange server |
| Counter: one root key per visitor | The document grows with every visitor, visitor ids are client-supplied so the count is no more trustworthy, and a lost first view is only off by one |
| Counter: `DedupCounter` for unique visitors | Actor ids are client-supplied, so anyone can inflate the count (yorkie#2289) |
| Counter: create `views` through `initialRoot` | Does not close the first-view race: two attaches that find the document empty each set the root, as the comments task found |
| Presence: Channel broadcast for cursors | No per-session state, no join/leave or late-joiner state, and a MongoDB read per Broadcast |
| Presence: cursors in page coordinates | Breaks across window widths; area-relative fractions hold for fixed layouts |
| Presence: spline interpolation (perfect-cursors) | Smooth, but every cursor runs one send interval behind |
| Presence: deltas for ink | A lost delta leaves a broken stroke until the next full state (#1540) |
| Presence: whole-session ink fade (tldraw laser) | Strokes linger until the drawer stops; the tail-eating fade keeps ink short and bounded |
| Presence: cursors on by default | Distracting on pages meant for reading, and empty most of the time |
| Counter: manual sync or polling | The count would move only on each poll and each poll is a request; the watch stream updates it as visitors arrive |
| Annotations: anchor to text ranges | A sketch has no text to anchor to; the element's box carries a sketch and a pin alike |
| Annotations: any CSS selector, built from classes and attributes | Anyone with the key writes it, and arbitrary selectors can throw or hang; `#id` and `nth-of-type` paths are enough to find the element again |
| Annotations: points as Yorkie arrays | Thousands of CRDT elements per sketch for data that never changes after Post |
| Annotations: store the draft in the document while drawing | Abandoned drafts would stay; presence drops them when the visitor leaves |
| Annotations: notes in `root.notes` | Concurrent first notes would each create the map and one would be lost |

## Tasks

- `docs/tasks/archive/2026/12/20261210-widgets-comments-todo.md`
- `docs/tasks/archive/2026/12/20261212-widgets-counter-todo.md`
- `docs/tasks/archive/2026/12/20261213-widgets-presence-todo.md`
- `docs/tasks/active/20261218-widgets-annotations-todo.md`
