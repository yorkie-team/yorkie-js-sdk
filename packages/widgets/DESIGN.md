---
name: Yorkie Widgets
description: Drop-in realtime widgets that live as guests on someone else's page.
colors:
  board-ink: "#16181b"
  flap-white: "#f1f0ea"
  signal-amber: "#f2b01e"
  board-ink-lifted: "color-mix(in srgb, #16181b, #fff 9%)"
  flap-leaf-upper: "color-mix(in srgb, #16181b, #fff 8%)"
  flap-leaf-lower: "color-mix(in srgb, #16181b, #fff 4%)"
  board-muted: "color-mix(in srgb, #f1f0ea 72%, #16181b)"
  ink-text: "color-mix(in srgb, currentColor 76%, transparent)"
  ink-soft: "color-mix(in srgb, currentColor 66%, transparent)"
  ink-rule: "color-mix(in srgb, currentColor 18%, transparent)"
  danger: "#b42318"
  danger-dark: "#ff8a7a"
  danger-on-board: "color-mix(in srgb, var(--danger) 60%, var(--board-fg))"
  marker-edge: "#fff"
  pen-coral: "#e05a51"
  pen-sky: "#228ec3"
  pen-leaf: "#5e9438"
  pen-violet: "#9372e1"
typography:
  board-label:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.8em"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "0.08em"
  flap-figure:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1.5em"
    fontWeight: 600
    lineHeight: 1.45
    letterSpacing: "0em"
    fontFeature: "tnum"
  body:
    fontFamily: "inherit"
    fontSize: "max(15px, 0.85em)"
    lineHeight: 1.5
  name:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.94em"
    fontWeight: 600
    lineHeight: 1.5
  time:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.87em"
    fontWeight: 500
    lineHeight: 1.54
    fontFeature: "tnum"
  button:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.94em"
    fontWeight: 600
    lineHeight: 1
  label:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.8em"
    lineHeight: 1.4
  code:
    fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace"
    fontSize: "0.92em"
rounded:
  tile: "2px"
  toggle: "3px"
  control: "4px"
  pill: "13px"
  dot: "50%"
spacing:
  tile-gap: "2px"
  xs: "4px"
  sm: "8px"
  field: "10px 12px"
  row: "14px"
  md: "16px"
  board: "0.83em 1.17em"
components:
  board-strip:
    backgroundColor: "{colors.board-ink}"
    textColor: "{colors.flap-white}"
    typography: "{typography.board-label}"
    rounded: "{rounded.control}"
    padding: "{spacing.board}"
  flap-tile:
    backgroundColor: "{colors.flap-leaf-upper}"
    textColor: "{colors.flap-white}"
    typography: "{typography.flap-figure}"
    rounded: "{rounded.tile}"
    width: "1em"
    height: "1.45em"
  time-tile:
    backgroundColor: "transparent"
    textColor: "{colors.ink-text}"
    typography: "{typography.time}"
  time-tile-arriving:
    backgroundColor: "{colors.board-ink}"
    textColor: "{colors.flap-white}"
    rounded: "{rounded.tile}"
    width: "1em"
    height: "1.54em"
  field:
    textColor: "inherit"
    rounded: "{rounded.control}"
    padding: "{spacing.field}"
    height: "44px"
  button-post:
    backgroundColor: "{colors.board-ink}"
    textColor: "{colors.flap-white}"
    typography: "{typography.button}"
    rounded: "{rounded.control}"
    padding: "0 18px"
    height: "44px"
  button-post-hover:
    backgroundColor: "{colors.flap-leaf-upper}"
  button-post-dark:
    backgroundColor: "{colors.flap-white}"
    textColor: "{colors.board-ink-lifted}"
  button-post-dark-hover:
    backgroundColor: "color-mix(in srgb, #f1f0ea, #16181b 10%)"
  reaction-chip:
    backgroundColor: "transparent"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "3px 9px"
    height: "26px"
  reaction-chip-pressed:
    backgroundColor: "{colors.board-ink}"
    textColor: "{colors.flap-white}"
  reaction-chip-pressed-dark:
    backgroundColor: "{colors.flap-white}"
    textColor: "{colors.board-ink-lifted}"
  button-delete:
    backgroundColor: "transparent"
    textColor: "{colors.ink-text}"
    rounded: "{rounded.control}"
    padding: "4px 8px"
    height: "24px"
  button-delete-armed:
    backgroundColor: "{colors.danger}"
    textColor: "#fff"
---

# Design System: Yorkie Widgets

## Overview

**Creative North Star: "The Arrivals Board"**

The widget is a guest on someone else's page, so it owns exactly one object: a slim near-black board strip, like a station's arrivals board, whose split-flap tiles count who is reading now and how many comments exist. While the visitor is alone with an empty thread the board folds to a hairline, so it never outweighs the host's heading, and opens when a second reader or the first comment arrives. Everything under the strip, the composer and the rows, takes the host's font, text color and ground, and draws its structure in hairlines of that same color. Comments land like trains: each is one row, its time flips in on dark tiles at the right edge, and a short amber wash marks the newest arrival before the tiles settle back to plain figures.

Density is a reading column's: 600-800px wide, rows separated by one device pixel, no cards, no avatars, no boxes around messages. Color is rationed. The board's ink and flap white appear only in the strip and in the small dark tiles and filled controls that echo it; signal amber appears only while the connection is live.

The system rejects the comment-widget default of avatar cards in bordered boxes with a Markdown tab bar.

**Key Characteristics:**
- One owned color object (the board strip); the rest inherits from the host.
- Four inks drawn from `currentColor`: full, text (76%) for small secondary text, soft (66%) for outlines and rule (18%).
- Split-flap figures with tabular numerals, flipping on change.
- Hairline rules, dashed while pending, solid once synced.
- Amber is a state, not a brand color: it means live.

## Colors

A near-black board with off-white flap figures and one amber signal, set on whatever ground the host provides.

### Primary
- **Board Ink** (`board-ink`): The strip's ground, an arriving row's time tiles, the Post button and the pressed reaction chip. Host-overridable through `--yorkie-board-bg`. In dark hosts the default ink lifts toward white (`board-ink-lifted`) so the strip stays a visible object instead of dissolving into the page; a host's own `--yorkie-board-bg` is used as set, since lifting a light brand color toward white sank its labels to about 1.6:1.
- **Flap White** (`flap-white`): Figures and labels on the board and on every dark tile. Overridable through `--yorkie-board-fg`. Without that override the widget picks the figures by the board's fill: a light board (one that reads better with dark figures than with Flap White, such as a host's brand color) takes Board Ink figures, on the strip, the tiles, Post and the pressed chip alike. In dark hosts with a dark board it also becomes the Post fill, the pressed-chip fill and the focus ink, with lifted Board Ink as the label on those fills.

### Secondary
- **Signal Amber** (`signal-amber`): The live dot (with a 1px inset ring in the board's figures on a light board, where amber sat too close to a lavender brand fill), an arriving row's mark and text selection (40%). On light hosts the mark is a wash, 18% fading to transparent at 60% width; on dark hosts, where that wash reads as a brown smudge, it is a 2px underline along the row's bottom edge that fades out the same way. Overridable through `--yorkie-board-live`.

### Neutral
- **Flap Leaves** (`flap-leaf-upper`, `flap-leaf-lower`): The two halves of a split-flap tile, 8% and 4% toward white from the board ink, split by a 1px gap of board ink. The upper leaf doubles as the Post button's hover fill.
- **Board Muted** (`board-muted`): Status text, "Reading now" label and the hollow dot ring whenever the widget is not live.
- **Ink Text** (`ink-text`): Small secondary text: placeholders, hints, the composer note, notices, "Sending…", times at rest, the Delete label, "Show older", the "Powered by Yorkie" link and the quiet strip's not-live status. Resolves against the host's text color. At 66% this text fell to about 3.3:1 on minima's dim dark skin.
- **Ink Soft** (`ink-soft`): Outlines and marks: field borders, the add-reaction chip and its icon, the Delete outline, pending row rules, the hollow dot ring on the quiet strip, the strip's rule on dark hosts. They meet 3:1 and read heavy enough on the themes tried. Resolves against the host's text color.
- **Ink Rule** (`ink-rule`): Row and notice separators. Resolves against the host's text color.
- **Danger** (`danger`, `danger-dark` in dark hosts): Error text and the armed Delete fill, with white or board-ink figures respectively. Overridable through `--yorkie-danger`, which then applies to both themes.

### Named Rules
**The Amber Means Live Rule.** Signal amber appears only while the connection phase is live, and on the board only as the live dot. The "Reading now" label stays in the board's figures, since amber type fell to about 1:1 on a recolored board. In connecting, offline, error and setup phases the dot turns hollow, the labels go to Board Muted and the reader count dims to 60%. A stale count never sits in live colors.

**The Guest Ink Rule.** Only the board strip and the elements that echo it (tiles, Post, pressed chip, armed Delete) set their own colors. Composer, rows, notices and footer inherit the host's text color and ground and derive every other value from `currentColor`, in four inks only: full, text, soft and rule.

**The Lift, Don't Vanish Rule.** On a dark host the default board lifts 9% toward white and the focus ink switches to Flap White. The widget reads the host's ground (the nearest opaque background under it, across shadow roots, or the canvas of a page that opts into a dark color scheme) and calls the page dark when that ground is darker than an sRGB gray of 0.4 or the host's text is lighter than it. With no ground to read (a background image on the way), text lighter than a 0.5 gray decides. Text alone misread dim themes: minima's dark skin sets rgb(149, 149, 149) on #181818. The `theme` attribute (`light`, `dark`, `auto`) overrides the reading.

**The Focus Is Not Amber Rule.** Focus rings use `--yorkie-focus`: Board Ink on light hosts, Flap White on dark. Amber is reserved for live and a currentColor mix fell to about 1.3:1 on filled controls.

## Typography

**Body Font:** inherited from the host page.
**UI Font:** the system UI stack, overridable through `--yorkie-ui-font`.
**Mono Font:** the system mono stack, overridable through `--yorkie-mono-font`; used only for code in the setup notice.

**Character:** The host's voice carries the comments; the widget speaks in small, firm system sans for its own chrome and in tabular figures on the board, like platform signage.

### Hierarchy
- **Flap figure** (600, 1.5em of the board's size, 1.45): Reader and comment counts on split-flap tiles, tabular numerals, centered.
- **Board label** (600, 0.8em, 0.08em tracking, uppercase; 0.04em under 480px containers): "Reading now", "Comments" and the status word on the strip.
- **Name** (600, 0.94em, 1.5): The commenter's display name in the left column.
- **Body** (inherited family, max(15px, 0.85em), 1.5): Comment text, capped at 70ch, preserving line breaks.
- **Time** (500, 0.87em, 1.54, tabular): Ink Text at rest, set tight like any other text; only an arriving row opens one 1em slot per digit and fills it with Board Ink.
- **Button** (600, 0.94em, 1): Post.
- **Label** (0.8em, 1.4): Hints, "Sending…", reaction counts, the footer.

### Named Rules
**The Host Voice Rule.** Comment bodies and form text use `font: inherit`. The widget never imposes a reading face on the host.

**The Tabular Figures Rule.** Every number that can change (counts, times, reaction counts) uses tabular numerals so a flip never shifts its neighbors.

## Layout

A single column that fills its container, with container queries rather than viewport breakpoints, since the host decides the width.

- **Width:** the widget is a block that fills its container up to `--yorkie-max-width` (50rem by default), start-aligned like the text around it. Real themes' columns (688px to 800px) sit under the cap and are unchanged; a page with no column of its own (zero CSS) stops at a reading measure instead of running edge to edge.
- **Space above:** 2.5em above the widget sets the thread apart from the article's last paragraph; it collapses with the host's margins and drops to 0 when an author's own heading (h1 to h6) sits right before the widget. Hosts override it with an ordinary `margin` on `yorkie-comments`, and a universal margin reset on the host (Tailwind's preflight `* { margin: 0 }`, as on vitepress.dev) zeroes it like any other element's margin, since outer rules win over `:host`.

- **Board strip:** full column width, wrapping flex, in one of two forms (see Board Strip below). Quiet, it is one 12px line: the dot, the status word and a 1px rule to the right edge. Full, the readers unit sits left; "Comments" and the status word travel as one pair so the status is never alone on a line. Under 480px the strip tightens to 9px 10px padding and 12px gaps. Under 400px (phones) the full board takes two lines on purpose: the dot, "Reading now" and the status word on the first, "Comments" under "Reading now" on the second, so the live dot never leaves its status word. One line fit a 358px column only with one-digit counts.
- **Composer:** a three-track grid, name (150px), comment (flexible), Post (auto), 8px by 10px gaps, 16px above. Under 560px name and comment take full width and Post shares the third line with the hint.
- **Composer hint:** the shortcut ("⌘ Enter to post" on a Mac, "Ctrl+Enter to post" elsewhere) is hidden on touch devices (`hover: none` and `pointer: coarse`); the characters-left countdown keeps the line.
- **Rows:** a three-track grid, name (up to 120px), message (the rest, its body capped at 70ch), side (its content's width) for the time line and Delete, so every row's time ends on the widget's right edge, in line with Post and with each other; 16px column gap, 14px vertical padding, baseline aligned on the name and the time. A row with no reactions showing puts the add-reaction chip on the time line, just before the time, instead of on a line of its own; times stay right-aligned and the DOM order follows the visual order. Under 480px the time line stays top right beside the name, the body spans the row, and Delete closes the last line so visual order matches tab order.
- **Touch targets:** fields, Post and "Show older" are at least 44px tall; chips at least 26px.
- **Footer:** "Powered by Yorkie", small, right-aligned, last.

## Elevation & Depth

Flat. There are no drop shadows. Depth comes from the board's fill against the host ground and from the flap tile's two leaves split by a 1px gap. The only `box-shadow` is an inset edge: the 1.5px ring that draws the hollow offline dot, and the 1px ring in the board's figures around the live dot on a light board.

### Named Rules
**The Earned Board Rule.** The full board appears only once there is something to count beyond the visitor: a second reader or a comment. Until then the strip is a hairline with the dot and the status word.

**The Flat Board Rule.** Surfaces never float. If a control needs an edge, it gets an inset hairline, not a shadow.

## Shapes

Small, mechanical corners: tiles at 2px, the strip's 24px toggles at 3px, the board, fields, Post, Delete and the setup notice at `--yorkie-radius` (4px by default), reaction chips as full pills (13px on a 26px height), the live dot a circle. Lines are one device pixel (`1px`, halving to `0.5px` at 2dppx) in Ink Rule or Ink Soft. Pending rows and the setup notice use a dashed hairline; everything settled is solid. In forced-colors mode every filled object (board, flap tiles, arriving time tiles, Post, pressed chip, the annotations' pen popover and caption, markers, cards and tags) gains a 1px CanvasText border, and the unposted pin a dashed one. Rings drawn as box-shadows drop out there, so Annotate and the pen chip take a 1px ButtonText border, a pressed toggle fills with Highlight, and the picked pen a 2px Highlight border.

## Components

### Board Strip (signature)
The arrivals board, in two forms.
- **Quiet:** while no one else is known to be reading and no comment is known (alone with an empty thread, and also while connecting, in the error and setup phases, before the counts arrive). No fill and no flap tiles: the live dot, the status word in board-label type on the host's ink, and a 1px rule to the right edge in Board Ink (Ink Soft on dark hosts, where the lifted ink would vanish as a line). In not-live phases the label and the hollow dot ring use Ink Soft, since Board Muted is tuned for the board's fill.
- **Full:** Board Ink ground, Flap White figures, board-label type. Holds the live dot (the only amber on the board), "Reading now" with its flap tiles, "Comments" with its flap tiles, and the status word (Live, Connecting, Offline, Not connected, Setup needed) pushed right.
- **Opening:** a second reader or the first comment opens the full board once, in one authored motion: the board's height grows from the quiet line and a clip opens from a 1px line through its middle, 460ms on the house ease, while the changed digit flips. Reduced motion swaps instantly. The board then stays full for that thread, so a reader leaving never moves the composer; a new `document-key` starts quiet again.
- **Screen readers:** the counts ("1 reading now.", "0 comments.") and the status word stay in the accessible text in both forms.
- **Error phase:** a "Try again" text action sits beside the status word (see Buttons). It is the only "Try again": the failure notice names the problem and the recovery hint without repeating the action, and a retry that fails again returns focus to it.

### Flap Tile (signature)
- **Anatomy:** 1em by 1.45em, 2px corners, upper leaf 8% and lower leaf 4% toward white, a 1px Board Ink gap across the middle behind the figure, never a stroke through it (a line across "0" read as a slashed zero).
- **Motion:** when a digit changes, the figure flips down from `perspective(60px) rotateX(-72deg)` with a brief brightness flash over 460ms on the house ease `cubic-bezier(0.16, 1, 0.3, 1)`.
- **Blank tiles:** a count with one digit keeps two tiles, and the leading one is blank, like an unused position on an arrivals board: `[ ][3]`, never `[0][3]`, which read as a code on every strip. A blank tile has the same size, leaves and gap and no figure; the last tile always shows one. A blank that gains a digit flips it in (9 to 10 flips the blank to 1); a tile that empties just goes blank. The accessible text is unchanged. Forced colors keep the blank tile's 1px border. Compact views (`1.2M`) and time tiles (`02:49`, `DEC 09`) are unchanged.

### Time Tiles
Right-aligned on the time line. The face reads `14:02` today, `DEC 09` earlier this year and `DEC 09 ’25` for an older year; the full timestamp stays in the title and the screen-reader label.
- **At rest:** plain Ink Text tabular figures with no fill, no per-digit width and no spacing, so it reads `02:49`, not `0 2 : 4 9`, and the board stays the heaviest ink.
- **Arriving:** each digit opens a 1em by 1.54em slot (2px corners, 2px apart), fills with Board Ink (lifted on dark hosts, as on the strip) and Flap White, and flips in over 520ms, staggered 70ms per tile. After about two seconds the fill fades and the slots close back to plain text over 1.2s with the wash, so the row does not jump when it stops arriving.

### Inputs / Fields
- **Style:** 44px minimum height, 10px 12px padding, hairline Ink Soft border, `--yorkie-radius` corners, a 3% currentColor wash, inherited font and color at no less than 16px (`max(16px, 1em)`), since iOS Safari zooms into a smaller field on focus. Body text keeps its own size. The comment field grows with its content to 16em, then scrolls.
- **Hover:** the border goes to full ink.
- **Focus:** 2px focus ring at a 1px offset; the caret uses the focus ink.

### Buttons
- **Post:** Board Ink fill, Flap White label, `--yorkie-radius` corners, 44px tall, 0 18px padding. Hover lifts to the upper flap leaf over 160ms. Disabled at 55% opacity. On dark hosts with a dark board it inverts to a Flap White fill with a lifted Board Ink label, so it reads as the primary action and clears 3:1 against the ground without an edge; hover steps 10% toward the board ink. A light board keeps its own fill on dark hosts, where it already stands off the ground.
- **Delete:** an outline control (hairline Ink Soft border, Ink Text label, `--yorkie-radius` corners, 24px tall). Hover goes to full ink. It fills with Danger only once armed by a first press.
- **Text actions (Show older, footer link):** no chrome, Ink Text, hairline underline at a 3px offset, full ink on hover.
- **Board "Try again":** in the error phase the strip carries its own text action beside the status word, in board-label type and Flap White with the same hairline underline, 24px tall, its focus ring in Flap White.

### Chips (reactions)
- **Style:** hairline Ink Soft pill, transparent, label type, emoji plus tabular count. The emoji sits in a fixed 1.25em box, centered, so every chip is 26px tall with the same baseline whatever the platform's emoji font.
- **Placement:** chips with a count and the add-reaction chip share the reactions line under the body. With nothing to show, the add-reaction chip moves to the time line, always visible, touch included.
- **Add chip at rest:** with a fine pointer (`hover: hover` and `pointer: fine`) it repeats on every row, so at rest it is the soft-ink glyph alone with no outline; the outline returns on row hover, while the row holds focus and on its own focus ring, and goes full ink while the picker is open. On touch it is always outlined.
- **State:** hover washes 8% currentColor; pressed (your reaction) fills with Board Ink and Flap White, and with Flap White and lifted Board Ink on dark hosts with a dark board. The add-reaction chip carries an inline 16px stroke icon in soft ink and goes to full ink while its picker is open.

### Rows
One message per row. A row the visitor just posted keeps a dashed Ink Soft rule and a "Sending…" line until it syncs, then the rule turns solid Ink Rule and the row arrives like anyone else's, once. An arriving row gets the amber mark, which holds about two seconds and fades over 1.2s: on light hosts a wash inside the row box, flush with the column edge the host aligns everything to; on dark hosts a 2px underline that fades the same way, since a rail at the left edge would cut into the name. A burst of other readers' rows landing within a second (a seed, a bulk write, a catch-up after a reconnect) marks only its newest row; the visitor's own row always gets its arrival. Delete appears on the visitor's own row only once it has synced, so it never sits beside "Sending…". Deleted rows drop out with no tombstone. Focused rows draw their ring inside (-2px offset).

### Notices
Connecting, empty, offline and failure notices are Ink Text paragraphs with an Ink Rule bottom hairline and 18px vertical padding. The failure notice ("Couldn’t load comments. Check your connection.") carries no button; the board's "Try again" is the action. The setup notice (missing API key) is boxed in a dashed Ink Soft hairline at `--yorkie-radius` corners with code in the mono stack, and links "Yorkie Dashboard" in a new tab.

### Composer note
Until a post saves a name in this browser, one Ink Text label-type line closes the composer: "Your name is shown with your comment and saved in this browser." It describes the name field and disappears after the first named post, so returning visitors see a calmer composer.

### Counter
`<yorkie-counter>` is the board strip alone, set compact so it can sit in a host's run of text ("Posted 9 December · 7 min read · [counter]") as well as on its own in a footer or sidebar.
- **Anatomy:** the live dot, "Reading now" with its flap tiles, "Views" with its flap tiles, and the status word with "Try again" in the error phase. No heading, no list, no form: the strip is a labeled group ("Page views").
- **Always full:** the counter has no quiet form. The Earned Board Rule keeps an empty thread from outweighing the host's heading; a counter's counts are all it shows, so folding them away would leave a dot and a word that say nothing, and a page that has loaded has at least one view.
- **Live without the word:** while live, the amber dot carries it and the status word stays in the accessible text only, which keeps the strip short enough for a meta line. Connecting, Offline, Not connected and Setup needed show the word as on the comments board.
- **Size:** an inline block sized to its content, `vertical-align: middle`, no outer margin. Its text follows the host's size (at least 13px) instead of the comments' 15px floor; board labels at 0.75em with 0.06em tracking, flap figures at 1.3em of that, 0.3em by 0.55em padding and 1em between units, so the strip stands about one line of a 15px host tall.
- **Compact views:** from a million the face reads `1.2M`; the point is a narrow mark (0.3em, no leaves) between tiles rather than a flap of its own, so it reads as a decimal point and not a missing digit.
- **No brand mark:** no "Powered by Yorkie" link. In a byline or footer it would be one more link and tab stop in the host's own text, and Brand Commitments allow at most a small mark, not one per widget; the comments widget on the same page carries it.
- **Setup message:** under the strip, in the same dashed notice as comments, capped at 32em. A failure's reason goes to the status word's title and is announced once; count changes are never announced.

### Presence
`<yorkie-presence>` is the counter's compact strip with faces instead of a second count: who is on this page right now. Its cursors and ink are the only things any widget draws outside its own box, so they follow the guest's restraint more strictly than the strip.
- **Anatomy:** the live dot, "Here now" with its flap tiles (the count, at least 1), up to five avatar dots and `+K` for the rest, then the Quiet and Draw toggles when the host turned them on, and the status word with "Try again" in the error phase. A labeled group ("Who is here"); the stack is visual only and the screen-reader sentence carries it: "You and 2 others are here." plus the names while three or fewer others are here. Arrivals are never announced.
- **Avatar dots:** circles as tall as a flap tile (1.9em of the board label), 0.25em apart, filled with the visitor's palette color and the initial in the palette's text color (Board Ink). The visitor's own dot comes first with a 1.5px ring in the board's figures, offset 1.5px, so "you" reads without a word or a new color. Names show as the dot's `title`. These are the only avatars in the system, and they are dots on the board, not pictures in rows.
- **Palette:** eight fills (coral, orange, leaf, teal, sky, violet, orchid, pink) at a relative luminance near 0.237, where Board Ink initials clear 4.5:1 and the fill clears 3:1 against Board Ink, the lifted dark-host board and a Flap White board. Amber is left out: it means live. A presence's color is painted only if it is one of these; anything else falls back to a color picked from the name.
- **Toggles:** 24px icon buttons with 16px stroke icons (Quiet: a pointer arrow struck through, the slash across the arrow's axis with a gap cut around it; Draw: a pen), Board Muted at rest, the upper flap leaf on hover, and filled with the board's figures and the icon in the board ink when pressed, like a pressed reaction chip. They overhang the strip's padding by 4px instead of growing it. `aria-pressed` and an `aria-label` name the state; Quiet is remembered in this browser, and drawing turns Quiet off. Draw is hidden on coarse pointers, which never send.
- **Cursors:** a page overlay above `area` (z-index 2147483000, `pointer-events: none`, `aria-hidden`). A cursor is an 18 by 22 arrow in the visitor's color with a 1.5px white edge and a 0.75px Board Ink rim at 35% outside it, so it reads on light and dark pages, and a name tag 13px right and 19px below the tip: the visitor's color, Board Ink text, 600 12px system sans, 3px 6px padding, 4px corners, no shadow. Within 160px of the area's right edge the tag hangs to the left of the arrow so it stays inside the area. At most eight show, the most recently moved; the local visitor's never draws.
- **Ink:** 3px strokes in the drawer's color with round joins, in six bands rising from 35% to full alpha toward the head, so the tail fades as it is eaten. Bands meet with butt caps; the head ends in a full-alpha dot. While drawing, the pointer is a Board Ink pen with a Flap White edge.
- **Motion:** cursors glide on a critically damped spring and snap on long jumps, on reappearance and always under reduced motion; the toggles take the 160ms color transition. Nothing else moves.

### Annotations
`<yorkie-annotations>` is the presence strip's sibling for review: notes pinned over `area`, each with an optional sketch. Its markers, sketches and cards are, with presence's cursors, the only things a widget draws outside its own box, so they follow the same overlay rules.
- **Anatomy:** the compact strip with the live dot, "Notes" with its flap tiles (open notes) and "Open" inside one button (the count; "Go to next open note", Shift for the previous), then the Annotate toggle (a pen icon and the word, the strip's main action), the Hide notes toggle (an eye struck through, with Quiet's masked gap) and the pen chip, and the status word with "Try again" in the error phase. Annotate wears a hairline outline in the board's figures (40%, about 3.5:1) at rest and fills when pressed; the count takes the same hairline only on hover and never dims. The pen chip closes the toggles: the current swatch and a size dot as wide as the stroke (or the eraser icon) with a caret. It keeps its slot at the strip's end in both modes, with a mouse or on touch, invisible and inert at rest and shown while annotating, so the strip wraps the same either way and annotate mode never moves `area` under the pen. At rest on touch the strip is one 34px row at 360, 375 and 393px. A labeled group ("Notes on this page"); the screen-reader sentence carries the counts: "2 open notes, 1 resolved."
- **Pen popover:** the chip opens a second board that hangs 4px below the widget's box in line with the chip, kept 8px inside the viewport: four color swatches, three size dots and the eraser, each a 24px toggle with 3px corners, split by hairline separators. On touch the popover starts with "Pin only" (a pin icon and the words, the default, and the chip's face while it is picked) and its items are 32px; up to 480px wide it wraps to two rows, "Pin only" with the colors, then the sizes and the eraser. One selection style for all of them: the picked one is ringed (1.5px inset) in the board's figures, never filled. Arrow keys, Home and End move through it; a pick, Escape (focus back on the chip, and the layer leaves annotate mode alone) or a press outside closes it. It is cut out of the capture surface while open.
- **Caption:** while annotating, until the first stroke or pin of that time in annotate mode, one line hangs 4px below the strip: "Draw on the page or click to pin a note · Esc to stop" (touch, pin only: "Tap the page to pin a note · Done to stop"; touch, drawing: "Drag to draw · tap to pin · Done to scroll"), on the board's ground in its figures, 12px system sans, 3px 8px padding, `--yorkie-radius` corners, kept 8px inside the viewport. It hangs over the page, out of the flow, because a line pushed into the page would move `area` under the pen; it is cut out of the capture surface like the strip, and gives way to the open pen popover. Entry is announced once.
- **Pen colors:** four of the presence palette (coral, sky, leaf, violet), each clearing 3:1 against white and against Board Ink, so a stroke reads on light and dark pages. A stored stroke paints only palette colors; anything else falls back to coral. Sizes are 2, 4 and 8 CSS pixels, never scaled with the area, so a sketch keeps its weight in a narrower window.
- **Markers:** 28px circles at the note's spot, or 12px outside the top-right corner of its sketch, kept 14px inside the area. Filled with the color of the note's first stroke (the author's palette color for a pin) and the number in Board Ink, with a 2px white edge (`--marker-edge`, the one named white of the layer) and a 1px Board Ink rim at 35%, like the presence cursor, so they read on any page. The card's number disc stays in the author's color; the label and the card still name the author. Resolved: a 12px hollow dot, a 2px edge in the marker color inside a 1px `--marker-edge` ring, no number, its reply badge faded out, still a button with the same label and a 24px hit area (`::after`, inset -8px). On hover, keyboard focus (`:focus-visible`, not a mouse click's `:focus`) or while its card is open it grows to the full marker in Flap White with the colored edge and the number; Escape on a resolved card returns focus to the marker, so it stays full size until blur. Forced colors draw the dot with a CanvasText border and no fill. A note that fell back to area fractions and was drawn at an area width more than 10% away from the viewer's: a dashed edge at 70% opacity; an anchored note is never dashed. Hover and the open note scale the marker 1.15 over 160ms.
- **Reply badge:** a marker with replies carries their count at its top-right: a 16px pill in the board's ground and figures, 700 10px tabular figures, with a 1px `--marker-edge` ring; its label says it ("Note 2 by Ana, 3 replies: …").
- **Unposted pin:** the visitor's own pin before Post is a marker with no number, in the board's ink like its compose card, its edge dashed while pending (the system's pending rule). It is drawn only (`aria-hidden`; the compose card is its dialog), removed on discard and replaced by the numbered marker once posted.
- **Sketches:** quadratic-smoothed strokes with round caps and joins at full alpha, drawn on one viewport canvas clipped to `area`. Open notes always show; resolved ones only while their card is open. Replay redraws the strokes at the pace they were drawn, with pauses between strokes capped at 600ms; it is hidden under reduced motion.
- **"Is annotating" tags:** a peer's unposted sketch draws as it grows, with a tag above and right of it in the presence name-tag style (the visitor's color, Board Ink text, 600 12px system sans, 4px corners), kept 8px inside the viewport. Tags are `aria-hidden`; the sketch has no marker until it is posted.
- **Cards:** the note card and the compose card are the board, opened: Board Ink ground (read from the strip, so a host's `--yorkie-board-bg` and the dark lift reach them), Flap White text, `--yorkie-radius` corners, 12px padding, 320px wide, no shadow. They sit 22px beside their marker, on the side of the sketch nearer the marker first, then below or above it, and never over the strip, its caption or the pen popover; only when nothing fits do they cover their own sketch, still off the strip. Under a 560px viewport they dock to the bottom of the screen, 8px in from each edge; opening a note or its replay scrolls a sketch the card would cover up above it, and while the sketch replays the docked card shrinks to its head and buttons. Buttons are 28px outline controls in the board's figures; Post and Reply fill with the figures. Delete arms to Danger on a first press, as in comments.
- **Note card head:** the number, author and time, then Previous and Next open note (28px icon buttons, shown with more than one open note, "Open note 2 of 5" for screen readers) and Close. A resolved note shows a line under the author, the check in the number's column: "Resolved by **Ana** · 12:04" in Board Muted with the name and check in the figures.
- **Reply form:** a name field only while this browser has no saved name, with the placeholder "Your name (else Amber Otter)" (the compose card's name field takes the same pattern), the reply field, and "⌘ Enter to reply" as a label-type line under it, hidden on touch.
- **Armed discard:** on a sketch or a note with text, the first Escape replaces the compose card's hint with "Press Esc again to discard." in Danger text, 600 12px, and Discard turns Danger; a second Escape within 4s discards, any other key or press disarms. Danger as text on the board is mixed 60% toward the figures (`danger-on-board`): a light host's dark red falls to about 2.7:1 on Board Ink, the mix clears 5.4:1. Fills keep the danger itself.
- **Touch:** on coarse pointers card buttons, Post, Reply and the reply field are at least 44px tall and the head's icon buttons 44px square.
- **Pointer:** while annotating, the pointer over `area` is a Board Ink pen with a Flap White edge (the presence draw cursor), or a translucent ring for the eraser. Without a fine pointer it is a plain crosshair; in Pin only drags scroll the page, and once a pen tool is picked on touch one-finger drags draw (the capture surface takes `touch-action: none` only then). Over the widget's own strip, caption and popover it passes through, so the toggles stay usable.
- **Keyboard pin:** a crosshair with the marker's white edge, shown only for keyboard focus on the page area (not when focus comes back after a mouse click on Post or Discard), starting in the middle of the part of `area` on screen whenever it is new or has scrolled away.
- **Motion:** marker scale and the 160ms color transitions; a resolved marker collapses to its dot and opens again over 160ms on the house ease, animating width, height, left and top rather than scale so the 2px edge does not thin, and under reduced motion it swaps instantly; the replay is the only drawn motion and runs only on request.

### Heading
A visually hidden `<h2>Comments</h2>` opens the section and labels it, so heading navigation finds the thread; the board stays the visible title.

### Motion
Motion is limited to the flips, the board opening from its quiet line, the arrival mark and its settle, 160ms color transitions on Post and chips, and the 160ms collapse of resolved markers, all on `cubic-bezier(0.16, 1, 0.3, 1)` except the ease-in fade of the mark and the tiles. Under `prefers-reduced-motion: reduce` every animation and transition is removed and values swap instantly.

## Do's and Don'ts

### Do:
- **Do** theme the widget only through `--yorkie-board-bg`, `--yorkie-board-fg`, `--yorkie-board-live`, `--yorkie-focus`, `--yorkie-danger`, `--yorkie-ui-font`, `--yorkie-mono-font`, `--yorkie-radius` and `--yorkie-max-width`, or the `theme` attribute.
- **Do** derive every dark-host value from those tokens (the lifted board ink, flap white); never a raw hex or the unlifted `--yorkie-board-bg`.
- **Do** derive every color below the board from `currentColor` in the four inks: full, text (76%), soft (66%) and rule (18%).
- **Do** draw rules as one device pixel (`--hair`: 1px, 0.5px at 2dppx).
- **Do** keep a pending row dashed until it syncs, then solid.
- **Do** keep every changing number in tabular figures and flip it on change, with reduced motion swapping instantly.
- **Do** keep focus rings 2px in the focus ink, offset 2px (1px on fields, -2px inside rows).

### Don't:
- **Don't** use signal amber for anything that is not live: not for focus, hover, links, errors or a stale count.
- **Don't** set the font, text color or background of the composer, rows or notices; they belong to the host.
- **Don't** add drop shadows, cards, avatars or bordered message boxes. The presence strip's avatar dots are one exception, on the board only; the annotation cards are the other, drawn as the board itself and only over the page, never in the host's column.
- **Don't** strike a line through a flap figure; the split is a gap behind it.
- **Don't** fill Delete before it is armed.
- **Don't** give the counter outer margins, a block display or a link of its own; it is a guest in a line of the host's text.
