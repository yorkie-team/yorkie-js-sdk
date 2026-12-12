---
created: 2026-12-10
updated: 2026-12-12
tags: [widgets, web-components, comments, counter, presence]
---

# Widgets: drop-in realtime widgets for static pages

## Problem

Static pages (plain HTML, Hugo, Astro, Jekyll, GitHub Pages) have no backend.
To add comments, developers reach for giscus, utterances, or Disqus, which are
request/response; live updates are paid or absent. Collaboration SDKs with live
UI (Liveblocks, Ably, Stream) ship React-only components and expect a token
server. A page-view count needs a counter service of its own. Yorkie can
offer live widgets that need only a public API key and one script tag.

### Goals

- `@yorkie-js/widgets`: Custom Elements that work from attributes alone, with
  no build step and no backend.
- `<yorkie-comments>`: a flat live comment thread with reactions and a
  "reading now" count.
- `<yorkie-counter>`: a live page-view count and the "reading now" count,
  small enough for a post header, a sidebar or a footer.
- A small ES module entry on unpkg and jsDelivr, with the SDK bundled in a
  chunk it loads itself, so the install is one `<script type="module">` tag
  plus one element. The same entry defines every widget.
- Connect only when the widget scrolls near the viewport; release the
  connection when the element leaves the DOM. The counter is the exception:
  it connects once the page is idle, wherever it sits, since a view counter
  must count page loads, not scrolls.
- Inherit the host page's font and colors; adapt to light and dark.

### Non-Goals

- Login or verified identity. Visitors are anonymous; the data model leaves an
  `author` object so a provider can be added later.
- Moderation, spam filtering, threading, Markdown, or editing.
- Unique-visitor counts or analytics such as referrers and history.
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
flap tiles, the amber live dot): `● Reading now [0][3]  Views [1][2][4][8]`
plus status.

- Views show every digit, at least two, up to 999,999. From 1,000,000 the
  tiles are compact: `1.2M`, `12M`, `120M`, `1.2B`, with one decimal under
  10. Compact values are truncated, not rounded, so they never overstate.
- Screen-reader text gives the full number with en-US grouping:
  "1,234,567 views.", "1 view.", "3 reading now."
- An unknown count shows `–` tiles. Status text and Try again work as in
  comments.
- Count changes are not announced in a live region, since the reading-now
  count churns. Only status changes are announced.

### Risks and Mitigation

| Risk | Mitigation |
|------|------------|
| Public key lets anyone write any thread | Project Allowed Origins plus per-document limits on the server; document the trust model. Origin can be forged off-browser, so limits matter more than origin checks |
| Abuse floods a thread | Body and name length caps in the widget; server-side document size limit |
| Bundle includes the whole SDK | The entry (80 KB, 24 KB gzip, both elements) renders the shells with no SDK; a hashed chunk with the SDK (832 KB, 205 KB gzip, via deep imports that skip devtools and the global) loads at idle. First build was one 876 KB file, 218 KB gzip |
| A CDN range URL mixes releases | The entry imports its chunk by relative, hashed name; the README tells hosts to pin an exact version |
| jsDelivr's bare package URL serves the entry from the package's parent directory, so the chunk 404s | The README tells hosts to keep the full `/dist/yorkie-js-widgets.js` path |
| A hostile writer stores garbage in the thread | Readers validate every entry, skip what does not parse, and re-apply the write-time caps, which also keep four combining marks per character so text cannot paint over the page; live arrivals widen the list to 200 rows at most |
| Host CSS leaks in or widget CSS leaks out | Shadow DOM; only inherited properties (font, color) cross on purpose |
| Anyone with the public key can inflate, reset or replace the view count | The count is a page-view count, not an audited number, and the README says so. A value that is not a Counter shows as unknown and is never overwritten; a negative value shows as 0 |

### Design Decisions

| Decision | Reason |
|----------|--------|
| Package in this monorepo | Versions and releases with the SDK; same CDN fields as `@yorkie-js/react` |
| SDK bundled, in a lazy chunk | Keeps the install to one tag while the first render costs about 24 KB gzip |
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

## Alternatives Considered

| Alternative | Why not |
|-------------|---------|
| Separate repository | Release would drift from the SDK; Dashboard only needs a published URL |
| Lit | Adds a dependency for one element |
| Document presence for the count | Heavier than a channel and couples the count to document attach |
| GitHub login in the first release | Needs an OAuth app and a token exchange server |
| Counter: one root key per visitor | The document grows with every visitor, visitor ids are client-supplied so the count is no more trustworthy, and a lost first view is only off by one |
| Counter: `DedupCounter` for unique visitors | Actor ids are client-supplied, so anyone can inflate the count (yorkie#2289) |
| Counter: create `views` through `initialRoot` | Does not close the first-view race: two attaches that find the document empty each set the root, as the comments task found |
| Counter: manual sync or polling | The count would move only on each poll and each poll is a request; the watch stream updates it as visitors arrive |

## Tasks

- `docs/tasks/archive/2026/12/20261210-widgets-comments-todo.md`
- `docs/tasks/active/20261212-widgets-counter-todo.md`
