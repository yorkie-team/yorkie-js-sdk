# Yorkie Widgets

Drop-in realtime widgets for static pages: one script tag and one element,
with no build step and no backend of your own. The first widget,
`<yorkie-comments>`, is a live comment thread with reactions and a count of
the people reading the page now.

## Install

```html
<script
  type="module"
  src="https://cdn.jsdelivr.net/npm/@yorkie-js/widgets@0.7.30/dist/yorkie-js-widgets.js"
></script>

<yorkie-comments api-key="YOUR_PUBLIC_API_KEY"></yorkie-comments>
```

Pin an exact version in the URL, as above, and keep the full
`/dist/yorkie-js-widgets.js` path: jsDelivr's bare package URL serves the
entry from the package's parent directory, where it cannot find its SDK
chunk. The entry file is small (about 15 KB gzip): it defines the element and draws its frame, then loads a second
file with `@yorkie-js/sdk` (about 204 KB gzip) from next to itself while the
page is idle. A range URL such as `@0` or no version at all can serve an
entry from one release and, after a CDN cache refresh, ask for a chunk only
an older or newer release has. unpkg serves the same files at
`https://unpkg.com/@yorkie-js/widgets@0.7.30/dist/yorkie-js-widgets.js`. Get a
public API key from your project in the
[Yorkie Dashboard](https://yorkie.dev/dashboard).

The widget connects when it scrolls within 200px of the viewport, and releases
the connection when the element leaves the page.

## Attributes

| Attribute      | Default                         | Meaning                                                        |
| -------------- | ------------------------------- | -------------------------------------------------------------- |
| `api-key`      | required for Yorkie's cloud     | Public API key of the Yorkie project                           |
| `rpc-addr`     | `https://api.yorkie.dev`        | Yorkie API address; a self-hosted server may not need a key    |
| `document-key` | derived from the page location  | Thread key: 4-120 characters from `a-z A-Z 0-9 - . _ ~`        |
| `theme`        | `auto`                          | `light`, `dark`, or `auto` (follows the host's text color)     |

The derived key is `comments-` plus the page's host and path and a short hash
of them, so each page has one thread. The URL is normalized first: the host's
case, a trailing slash or `index.html`, and the spelling of percent-escapes
(`%7e` and `~`, `%2f` and `%2F`) do not matter, and query strings and hashes
are ignored. Set `document-key` for anything stricter or looser: pages told
apart by query string, a page's canonical URL, one thread across URLs, or a
thread that stays when a page moves.

## Bundlers and TypeScript

`npm install @yorkie-js/widgets` and `import '@yorkie-js/widgets'` define the
element the same way. The package ships type declarations: `YorkieComments`,
`defaultRpcAddr`, `deriveDocumentKey`, `isValidDocumentKey`, and an
`HTMLElementTagNameMap` entry, so `document.querySelector('yorkie-comments')`
is typed. The import defines a Custom Element, so it runs in the browser
only: with server rendering (Astro frontmatter, a Next.js server
component), import it from client code.

## Styling

The widget fills the width of its container. In a container that sizes to
its content (an inline-block, a float, or a flex column with
`align-items: center`), give it a width, such as
`yorkie-comments { width: 100% }`.

The list and the composer inherit the host page's font and text color. The
counter strip at the top owns its colors, which you can change from the host:

```css
yorkie-comments {
  --yorkie-board-bg: #16181b; /* strip, Post, arriving time tiles */
  --yorkie-board-fg: #f1f0ea; /* digits and labels; Post on dark hosts */
  --yorkie-board-live: #f2b01e; /* live dot and arrivals */
  --yorkie-focus: #16181b; /* focus ring, both themes; #f1f0ea on dark */
  --yorkie-danger: #b42318; /* errors, armed Delete; #ff8a7a on dark */
  --yorkie-ui-font: system-ui, sans-serif; /* labels, buttons, digit tiles */
  --yorkie-mono-font: ui-monospace, monospace; /* code in the setup message */
}
```

While a visitor is alone on a thread with no comments, the strip folds to a
single line with the live dot; it opens when someone else arrives or the
first comment lands. On a dark host the strip lifts one step instead of
disappearing. Motion
follows `prefers-reduced-motion`, and text sizes follow the host's font size.

`theme="auto"` reads the host's text color. If you force `theme`, make it match
the page behind the widget: the list draws on the host's background, so a
`dark` widget on a light page has light text on a light ground. The focus ring
color is chosen per theme to keep 3:1 against that background; set
`--yorkie-focus` if your background is neither near white nor near black.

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
