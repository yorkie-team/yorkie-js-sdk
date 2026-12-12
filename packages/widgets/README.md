# Yorkie Widgets

Drop-in realtime widgets for static pages: one script tag and one element,
with no build step and no backend of your own. There are three widgets:

- `<yorkie-comments>`: a live comment thread with reactions and a count of
  the people reading the page now.
- `<yorkie-counter>`: a live page-view count and the same "reading now"
  count, small enough for a post header, a sidebar or a footer.
- `<yorkie-presence>`: who is on the page right now, with optional live
  cursors and short-lived ink.

## Install

```html
<script
  type="module"
  src="https://cdn.jsdelivr.net/npm/@yorkie-js/widgets@0.7.31/dist/yorkie-js-widgets.js"
></script>

<yorkie-comments api-key="YOUR_PUBLIC_API_KEY"></yorkie-comments>
<yorkie-counter api-key="YOUR_PUBLIC_API_KEY"></yorkie-counter>
<yorkie-presence api-key="YOUR_PUBLIC_API_KEY"></yorkie-presence>
```

The one script defines all three elements; use any of them. Pin an exact version in the URL, as above, and keep the full
`/dist/yorkie-js-widgets.js` path: jsDelivr's bare package URL serves the
entry from the package's parent directory, where it cannot find its SDK
chunk. The entry file is small (about 30 KB gzip): it defines the elements and draws their frames, then loads a second
file with `@yorkie-js/sdk` (about 205 KB gzip) from next to itself while the
page is idle. A range URL such as `@0` or no version at all can serve an
entry from one release and, after a CDN cache refresh, ask for a chunk only
an older or newer release has. unpkg serves the same files at
`https://unpkg.com/@yorkie-js/widgets@0.7.31/dist/yorkie-js-widgets.js`. Get a
public API key from your project in the
[Yorkie Dashboard](https://yorkie.dev/dashboard).

Comments connect when they scroll within 200px of the viewport. The counter
and presence connect as soon as they are on the page, once the browser is
idle, since they count page loads and readers (see [Counter](#counter) and
[Presence](#presence)). All three release the connection when the element
leaves the page.

## Attributes

All widgets take the same attributes; `<yorkie-presence>` adds three more (see [Presence](#presence)).

| Attribute      | Default                         | Meaning                                                        |
| -------------- | ------------------------------- | -------------------------------------------------------------- |
| `api-key`      | required for Yorkie's cloud     | Public API key of the Yorkie project                           |
| `rpc-addr`     | `https://api.yorkie.dev`        | Yorkie API address; a self-hosted server may not need a key    |
| `document-key` | derived from the page location  | Document key: 4-120 characters from `a-z A-Z 0-9 - . _ ~`      |
| `theme`        | `auto`                          | `light`, `dark`, or `auto` (follows the page's background)     |

The derived key is `comments-` plus the page's host and path and a short hash
of them, so each page has one thread. The URL is normalized first: the host's
case, a trailing slash or `index.html`, and the spelling of percent-escapes
(`%7e` and `~`, `%2f` and `%2F`) do not matter, and query strings and hashes
are ignored. Set `document-key` for anything stricter or looser: pages told
apart by query string, a page's canonical URL, one thread across URLs, or a
thread that stays when a page moves.

`<yorkie-counter>` derives its key the same way with the prefix `views-`, so
a page's count and its comments live in separate documents. Do not give both
widgets the same `document-key`: a key copied from comments would put the
count into the comments document. Give the counter its own key, such as
`views-` plus the same suffix.

## Counter

`<yorkie-counter>` counts page views: each page load adds at most one per
document key, once the counter has connected. A visitor who leaves before
it connects is not counted, and a refused increment is not retried, so the
count can run a little low but never double counts. Reconnecting (Try
again, a return through the back/forward cache) and a second counter with
the same key on the page do not add more. The count goes up live as other visitors load the
page, and the board also shows how many people are reading it now.

Unlike comments, the counter does not wait to be scrolled into view: a
counter in a footer would otherwise miss every reader who leaves without
scrolling. It connects once the page is idle, so every page load opens its
two streams, whether or not the reader ever sees it.

What it does not count:

- Unique visitors. A reload counts again, and so does every tab.
- Exact numbers. Anyone with the public API key can raise, reset or replace
  the count, so treat it as a rough signal, not analytics. If the stored
  value is not a counter, the widget shows dashes and leaves it alone.

Up to 999,999 the board shows every digit; from a million it shows `1.2M`,
`12M`, `1.2B` and so on, cut down rather than rounded up. Screen readers get
the full number.

Comments and the counter each keep two streams open to the server;
presence keeps one. Browsers allow six
HTTP/1.1 connections per host, so on a self-hosted server without HTTP/2
(plain `http://`), more than two widgets on one page can run out of
connections and stop receiving updates. The hosted API uses HTTP/2 and
has no such limit.

## Presence

`<yorkie-presence>` shows who is on the page right now. It loads from the
same script as the other widgets:

```html
<yorkie-presence api-key="YOUR_PUBLIC_API_KEY"></yorkie-presence>
```

Visitors see a small board strip, `● HERE NOW [0][3]`, with up to five
colored dots carrying each visitor's initial and `+K` for the rest. Their
own dot comes first, marked as you. Hover a dot for the name; screen readers
hear "You and 2 others are here." Like the counter, it connects once the
page is idle, so a strip in a header counts readers who never scroll.

Each visitor gets a random name, such as "Amber Otter", and a color, made
once and kept in this browser. It is not the name they use in comments.

Three more attributes turn on live cursors and ink:

```html
<yorkie-presence api-key="YOUR_PUBLIC_API_KEY" cursors ink area="main"></yorkie-presence>
```

| Attribute | Default | Meaning                                                                        |
| --------- | ------- | ------------------------------------------------------------------------------ |
| `cursors` | off     | Show other visitors' cursors over `area`, and share yours                      |
| `ink`     | off     | Add a draw toggle for short strokes that fade within seconds; needs `cursors`  |
| `area`    | `body`  | CSS selector of the element cursors and ink are drawn over                     |

- **Cursors.** While a visitor's pointer is over `area`, others see an arrow
  in that visitor's color with their name, gliding smoothly. Positions are
  shared as fractions of `area`'s width and height, so pick an element whose
  layout does not reflow much with window width; on reflowing text, a cursor
  can land on a different word than the visitor pointed at. Up to 8 cursors
  show at once. A cursor goes away when the pointer leaves `area`, when the
  tab is hidden, or after 5 seconds without movement.
- **Quiet.** With `cursors`, the strip has a Quiet toggle. It stops sharing
  the visitor's cursor and hides everyone else's. The browser remembers it.
- **Draw.** With `ink`, the strip has a draw toggle. In draw mode the
  visitor draws over `area` with a pen cursor, and each stroke fades from
  its tail within about 1.5 seconds. Escape or the toggle leaves draw mode;
  the strip stays clickable while drawing, even inside `area`.
  Outside it the page works as usual, so selecting text and clicking links
  are untouched.
- **Touch screens.** Phones and other coarse pointers never share a cursor
  or ink, since they have no hover. They still see other visitors' cursors,
  and their ink where the page has `ink`. A page without `ink` draws no
  one's ink.

Cursors follow `prefers-reduced-motion`: they jump instead of gliding.

Pick an `area` that scrolls with the page itself. Cursors and ink follow
the window's scroll, not a scroller nested inside the page: over an `area`
inside such a scroller, they drift when it scrolls. If `area` matches
nothing yet, nothing is shared or drawn until it does; the widget looks the
selector up again, so an `area` that a single-page app renders late or
replaces is picked up.

Cursors and ink draw in a layer above the page, at z-index 2147483000 by
default. To let a sticky header cover the cursors scrolling under it, set
`--yorkie-overlay-z-index` to an integer on the widget element or an
ancestor:

```css
yorkie-presence {
  --yorkie-overlay-z-index: 5; /* under a header at z-index 10 */
}
```

The element fires a `presencechange` event whenever the count changes, with
the count in `event.detail.count` (0 while it is not known yet), so a page
can react to company, such as playing a scripted demo only while the
visitor is alone.

Leave `document-key` unset or give the widget its own: its derived key uses
the prefix `presence-`, and it must not share a key with comments or the
counter.

## Bundlers and TypeScript

`npm install @yorkie-js/widgets` and `import '@yorkie-js/widgets'` define the
elements the same way. The package ships type declarations: `YorkieComments`,
`YorkieCounter`, `YorkiePresence`, `defaultRpcAddr`, `deriveDocumentKey`,
`isValidDocumentKey`, and `HTMLElementTagNameMap` entries, so
`document.querySelector('yorkie-comments')`, `'yorkie-counter'` and
`'yorkie-presence'` are typed. The import defines a Custom Element, so it runs in the browser
only: with server rendering (Astro frontmatter, a Next.js server
component), import it from client code.

## Styling

The widget fills the width of its container, up to `--yorkie-max-width`. In
a container that sizes to its content (an inline-block, a float, or a flex
column with `align-items: center`), give it a width, such as
`yorkie-comments { width: 100% }`.

The list and the composer inherit the host page's font and text color. The
counter strip at the top owns its colors, which you can change from the host:

```css
yorkie-comments {
  --yorkie-board-bg: #16181b; /* strip, Post, arriving time tiles */
  --yorkie-board-fg: #f1f0ea; /* digits, labels; picked to suit board-bg */
  --yorkie-board-live: #f2b01e; /* live dot */
  --yorkie-focus: #16181b; /* focus ring, both themes; #f1f0ea on dark */
  --yorkie-danger: #b42318; /* errors, armed Delete; #ff8a7a on dark */
  --yorkie-ui-font: system-ui, sans-serif; /* labels, buttons, digit tiles */
  --yorkie-mono-font: ui-monospace, monospace; /* code in the setup message */
  --yorkie-radius: 4px; /* board, fields, buttons */
  --yorkie-max-width: 50rem; /* cap on pages with no column of their own */
}
```

While a visitor is alone on a thread with no comments, the strip folds to a
single line with the live dot; it opens when someone else arrives or the
first comment lands. On a dark host the strip lifts one step instead of
disappearing. Motion
follows `prefers-reduced-motion`, and text sizes follow the host's font size.

`<yorkie-counter>` takes the same properties (all but `--yorkie-danger` and
`--yorkie-max-width` apply to it); set them on `yorkie-counter`, or on a
shared ancestor to theme both widgets at once. The counter is an inline
block sized to its content, with no margins and centered on the line, so it
fits in a run of text such as a post's date line; its text follows the
surrounding font size, down to 13px. Its strip never folds, since the counts
are all it shows, and it carries no "Powered by Yorkie" link.

`theme="auto"` reads the page's effective background. If you force `theme`,
make it match the page behind the widget: the list draws on the host's
background, so a `dark` widget on a light page draws its focus rings and
pressed reactions in light inks that barely show. The focus ring
color is chosen per theme to keep 3:1 against that background; set
`--yorkie-focus` if your background is neither near white nor near black.

## Fitting it to your site

### Where to put it

Put the element after the article, in your theme's comments slot if it has
one, rather than inside the post body. Themes style everything in the body
as article content: inside a post, the dark board can read as one more code
block. The widget keeps a top margin of 2.5em from whatever comes before it,
or none right after a heading. A CSS reset such as Tailwind's preflight
(`* { margin: 0 }`) removes that margin; set `margin-top` on the element if
your site uses one.

- **Hugo (PaperMod):** create `layouts/_partials/comments.html` in your site
  (`layouts/partials/` also works) with the script and the element.
  PaperMod renders that partial after the post footer when `comments: true`
  is set in `params` or in a post's front matter.
- **Jekyll (minima):** copy the theme's `_layouts/post.html` into your
  site's `_layouts/` and add the script and the element after the
  `post-content` div, where minima includes its Disqus comments.
- **VitePress:** use the `doc-after` layout slot from a custom theme, and
  load the script from `head` (see below).
- **Astro:** add the script (with `is:inline`, as Astro recommends for CDN
  scripts) and the element to the blog post layout, after `<slot />`.
- **Plain HTML:** put it inside your article column. On a page with no
  column, the widget caps itself at `--yorkie-max-width` (50rem).

For VitePress, `.vitepress/theme/index.ts`:

```ts
import { h } from 'vue';
import DefaultTheme from 'vitepress/theme';
import { useRoute } from 'vitepress';

export default {
  extends: DefaultTheme,
  Layout() {
    const route = useRoute();
    return h(DefaultTheme.Layout, null, {
      // `key` gives each page a fresh element, and so its own thread.
      'doc-after': () =>
        h('yorkie-comments', {
          key: route.path,
          'api-key': 'YOUR_PUBLIC_API_KEY',
        }),
    });
  },
};
```

and `.vitepress/config.ts`:

```ts
import { defineConfig } from 'vitepress';

export default defineConfig({
  head: [
    [
      'script',
      {
        type: 'module',
        src: 'https://cdn.jsdelivr.net/npm/@yorkie-js/widgets@0.7.31/dist/yorkie-js-widgets.js',
      },
    ],
  ],
  vue: {
    template: {
      // Lets Markdown pages and .vue files use the tag too.
      compilerOptions: { isCustomElement: (tag) => tag.startsWith('yorkie-') },
    },
  },
});
```

### Matching your design

The board is the one part with its own colors; set it from your theme's
tokens so it reads as part of the site.

```css
/* VitePress: the brand button colors and the base font */
yorkie-comments {
  --yorkie-board-bg: var(--vp-button-brand-bg);
  --yorkie-board-fg: var(--vp-button-brand-text);
  --yorkie-ui-font: var(--vp-font-family-base);
  --yorkie-radius: 8px;
}

/* Astro blog starter: the starter's body font */
yorkie-comments {
  --yorkie-ui-font: var(--font-atkinson);
}

/* PaperMod and other sites with rounder corners */
yorkie-comments {
  --yorkie-radius: 8px;
}
```

When you set only `--yorkie-board-bg`, the widget picks a light or dark
`--yorkie-board-fg` to match. A warm, cream-colored site might use a brown
board, with a deeper one for dark mode:

```css
yorkie-comments {
  --yorkie-board-bg: #5b4636;
}
@media (prefers-color-scheme: dark) {
  yorkie-comments {
    --yorkie-board-bg: #3a2f28;
  }
}
```

If your theme switches dark mode with a class or attribute instead, key the
override on that selector. `--yorkie-board-live` changes the live dot, the
only amber in the widget.

Width and spacing are plain CSS on the element:

```css
yorkie-comments {
  --yorkie-max-width: 40rem; /* or none to fill any container */
  margin-top: 4rem; /* replaces the default 2.5em */
}
```

Dark mode is automatic: the widget reads the page's effective background and
follows theme toggles. Set `theme="dark"` or `theme="light"` only to force
it, and never set `theme="dark"` on a light page.

The board already labels the thread "Comments", so your own heading above
it is optional.

## Trust model

Visitors are anonymous. A visitor's name and a random id are kept in this
browser's `localStorage` (`yorkie-widgets:identity`), which is what lets them
delete their own comments here. Where `localStorage` is blocked or full, the
identity lives in memory for this page view only; after a reload, the visitor
can no longer delete the comments they posted. This is a convenience, not
authentication: anyone with the public API key can write to any thread of the
project.

Protect a project with the server's controls, not the widget's:

- Set the project's Allowed Origins to your site. Browsers enforce origins,
  but a script outside a browser can forge them.
- Keep the server's per-document size limits on. The widget caps names at 40
  characters and comments at 2,000, but those caps run in the visitor's
  browser.

The same key lets anyone change a page's view count.

Presence names are random and kept in this browser. Nothing is written but
presence: the presence document's root stays empty, and cursors and ink
vanish when visitors leave or strokes fade.

There is no moderation yet.

## Development

Run these from the repository root:

```sh
docker compose -f docker/docker-compose.yml up --build -d  # local server
pnpm widgets dev          # dev page at http://localhost:5173 (?key=, ?theme=)
pnpm widgets build        # dist/yorkie-js-widgets.js and its SDK chunk
pnpm widgets test:unit    # no server needed
pnpm widgets test         # unit and integration, against the server
```

The dev page reads `VITE_YORKIE_API_ADDR` (default `http://localhost:8080`)
and `VITE_YORKIE_API_KEY`. Design notes: `docs/design/widgets.md`.
