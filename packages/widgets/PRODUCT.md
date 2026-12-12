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
docs page who leave a comment or a reaction, or who see how many others
are reading.

## Product Purpose

Drop-in realtime widgets backed by Yorkie. A developer pastes one script tag
and one element with a Yorkie project's public API key, and the page gets a
working, live feature. There are two widgets:

- Realtime comments with reactions: new comments and reactions appear for
  every open reader without a refresh, and the widget shows how many people
  are reading the page now.
- A counter: a live page-view count plus the "reading now" count, compact
  enough for a post header, a sidebar or a footer.

Success: a developer goes from nothing to a live comment thread or view count
on a static page in under five minutes, with no server of their own.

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
- Install path: `<script type="module" src="…/yorkie-js-widgets.js">` plus
  `<yorkie-comments api-key="…">` or `<yorkie-counter api-key="…">`; one
  entry defines both. A Yorkie project's Allowed Origins and
  per-document limits are the abuse guard on the server side.
- One Yorkie document per page and widget. The default document key derives
  from the page's location (`comments-` or `views-` plus host, path and a
  hash); a developer can set it explicitly. Keys must match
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
- Undecided: moderation and spam controls beyond server limits, comment
  threading depth, markdown support, pricing and Dashboard integration.

## Brand Commitments

Yorkie is the brand behind the widget, but on a host page the host's identity
leads. The widget carries at most a small "Powered by Yorkie" mark.

## Evidence on Hand

- Existing related example: `examples/react-page-view-counter`.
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
   only when the widget scrolls into view.

## Accessibility & Inclusion

WCAG 2.2 AA inside the widget: keyboard reachable, visible focus, labeled
controls, live-region announcements for incoming comments that do not flood
screen readers, and respect for `prefers-reduced-motion`. Counts are read as
full numbers but not announced as they change.
