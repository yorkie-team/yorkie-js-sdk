# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Dependency-free Web Components: standard Custom Elements with Shadow DOM,
using only `@yorkie-js/sdk`, built by Vite into a small entry file (the
elements and their shells) plus a hashed SDK chunk the entry loads on demand, so
a static page still loads it with a single `<script>` tag. The package lives at
`packages/widgets` (`@yorkie-js/widgets`) and ships through unpkg and jsDelivr
like `@yorkie-js/react`. Unlike the react package, the SDK is bundled in, so
the install stays one tag.

## Users

Developers who build static pages (plain HTML, Hugo, Astro, Jekyll, GitHub
Pages, docs sites, blogs) and want visitors to talk back without running a
backend. Their visitors are the second audience: people reading a post or a
docs page who leave a comment or a reaction, see how many others are
reading, or see who else is on the page. Annotations add a third: a team
reviewing a deployed page or prototype together, a designer, a developer
and a reviewer marking what to change on the page itself.

## Product Purpose

Drop-in realtime widgets backed by Yorkie. A developer pastes one script tag
and one element with a Yorkie project's public API key, and the page gets a
working, live feature. There are four widgets:

- Realtime comments with reactions: new comments and reactions appear for
  every open reader without a refresh, and the widget shows how many people
  are reading the page now.
- A counter: a live page-view count plus the "reading now" count, compact
  enough for a post header, a sidebar or a footer.
- Presence: who is on the page right now, as a strip of avatar dots. The
  host can add live cursors over part of the page and short-lived ink that
  fades within seconds.
- Annotations: notes pinned to spots of the page, each a text, a sketch or
  both. Others watch a sketch being drawn, replay it stroke by stroke, reply
  and resolve. Unlike presence ink, notes stay until resolved or deleted.

Success: a developer goes from nothing to a live comment thread, view count
presence strip or review layer on a static page in under five minutes, with no server of their own.

Long term, the Yorkie Dashboard hands out the install snippet per project, so
the widget must be configurable entirely by element attributes.

## Positioning

The comment widgets static sites use today (giscus, utterances, Disqus,
Cusdis) are request/response; live updates are a paid feature where they exist
at all. Collaboration SDKs with live UI (Liveblocks, Ably, Stream) ship
React-only components and expect a token server. This widget is live by
default, works on plain HTML, needs no backend, and is open source on an
open-source, self-hostable server.

## Operating Context

- Embedded inside someone else's page: the host owns fonts, colors, layout
  width, and light or dark theme. The comments widget sits under an article,
  usually in a 600-800px reading column, and on phones. The counter sits
  inline in a post header, a sidebar or a footer and sizes to its content.
  The presence strip sits in a header or a sidebar; its cursors and ink
  draw in an overlay over an element the host names (`area`). The
  annotations strip sits in the same places, and its notes draw in the same
  kind of overlay. Its `area` works best on a layout that does not reflow
  with the window width, such as a fixed-width app frame or canvas.
- Install path: `<script type="module" src="…/yorkie-js-widgets.js">` plus
  `<yorkie-comments api-key="…">`, `<yorkie-counter api-key="…">`,
  `<yorkie-presence api-key="…">` or `<yorkie-annotations api-key="…">`;
  one entry defines all four. A Yorkie project's Allowed Origins and
  per-document limits are the abuse guard on the server side.
- One Yorkie document per page and widget. The default document key derives
  from the page's location (`comments-`, `views-`, `presence-` or
  `annotations-` plus host,
  path and a hash); a developer can set it explicitly. Keys must match
  `^[a-zA-Z0-9\-._~]+$`, 4-120 characters.

## Capabilities and Constraints

- First release: anonymous visitors only. A visitor picks a display name that
  is stored in the browser; login (for example GitHub) is a later addition, and
  the data model leaves room for it.
- No moderation backend yet. Visitors can delete only their own
  comments, identified by a browser-local identity; this is a courtesy, not
  security, and the docs must say so.
- The counter counts page views, not unique visitors: a reload counts again.
  Unique counts would rest on client-supplied ids that anyone can spoof
  (yorkie#2289). Anyone with the public key can change the count, and the
  docs must say so.
- Presence names are random ("Amber Otter") and kept in the browser; they
  are never the comments name. Nothing but presence is sent, and nothing of
  it is stored: the document root stays empty and ink fades. Live cursors
  can distract, so the host opts in to cursors and ink, and visitors can
  turn them off with Quiet. Touch screens do not send cursors.
- Annotations are stored: anyone with the public key can post, reply,
  resolve and reopen any note, and only the browser-local identity lets a
  visitor delete their own. A resolve records who (the visitor's id and
  name) and when, shown as "Resolved by Ana"; it is attribution, not
  permission, since the id is browser-local. A note is pinned to the page
  element under its spot, by an `id` or a path selector plus a fraction of
  the element's box, so it follows that element when the page reflows or is
  redeployed. Selectors come from anyone with the key, so only the shape the
  widget writes is ever looked up. A note with no element, or whose element
  is gone, falls back to fractions of `area` plus the width it had, and the
  widget marks it when that width differs instead of hiding it. Unposted sketches travel
  in presence only. Touch screens draw with a finger from the pen chip, pin,
  read, reply and resolve.
- Undecided: moderation and spam controls beyond server limits, comment
  threading depth, markdown support, pricing and Dashboard integration.

## Brand Commitments

Yorkie is the brand behind the widget, but on a host page the host's identity
leads. The widget carries at most a small "Powered by Yorkie" mark.

## Evidence on Hand

- Existing related examples: `examples/react-page-view-counter`,
  `examples/simultaneous-cursors` (the cursor smoothing and fading ink the
  presence widget ports) and `examples/react-drawing-comment` (the sketch
  replay the annotations widget generalizes).
- No users, testimonials, or benchmarks yet; do not invent them.

## Product Principles

1. One tag to live. Every feature must work from attributes alone, with no
   build step and no backend.
2. Guest in someone else's house. Inherit the host's type and color, adapt to
   light and dark, never break the host's layout or leak styles either way.
3. Live is the default, not an upgrade. Realtime updates and the reader count
   are part of the base widget.
4. Honest about trust. Anonymous identity is a convenience; never present it as
   authentication.
5. Small enough to forget. Bundle size and connection cost stay low; connect
   only when the widget scrolls into view, unless it counts page loads or
   readers or pins notes over the page (the counter, presence and
   annotations).

## Accessibility & Inclusion

WCAG 2.2 AA inside the widget: keyboard reachable, visible focus, labeled
controls, live-region announcements for incoming comments that do not flood
screen readers, and respect for `prefers-reduced-motion`. Counts are read as
full numbers but not announced as they change.
