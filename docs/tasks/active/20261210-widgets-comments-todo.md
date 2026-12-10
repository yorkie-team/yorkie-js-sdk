**Created**: 2026-12-10

# Widgets: `<yorkie-comments>`

Design: [widgets.md](../../design/widgets.md)

## Plan

- [x] Scaffold `packages/widgets` like `packages/react` (package.json with
      unpkg/jsdelivr fields, Vite lib build to one ES entry (the SDK later
      moved to a lazy chunk, below),
      tsconfig, eslint, licence headers, `pnpm widgets` filter)
- [x] Document key derivation and identity storage, with unit tests
- [x] `<yorkie-comments>` element: shell, lazy connect, attach document and
      channel, render list, post, delete own, reactions, pending → synced
- [x] Arrivals board visual direction (surface brief), light and dark, reduced
      motion, keyboard and screen reader support
- [x] Dev page `packages/widgets/index.html` against the local server
- [x] Integration test: two clients see each other's comment and reaction
- [x] README with install snippet and trust model
- [x] `pnpm verify:fast` green; visual check at 390 and 1440 widths

### Review fixes (code, accessibility, visual, bundle)

- [x] Data model: one root key per comment (`c_<id>`), so two first comments
      on a new thread both survive; integration test for the race
- [x] Defensive reads: skip malformed entries, re-apply name/body caps,
      out-of-range `createdAt` reads as unknown, never throw from render
- [x] Keys: derived key always ends with a hash of host + path; readers
      channel key capped at 120 with a hash
- [x] Element: clear rows on close, leave setup when `api-key`/`rpc-addr`
      arrive late, reread identity on `storage`, "Live" from the stream or a
      sync, prune local ids, re-render edited bodies
- [x] Long threads: newest 50, "Show N older comments" reveals 50 more and
      focuses the first new row
- [x] Accessibility: fixed focus colors, focus kept on un-react and retry,
      picker Escape and first-choice focus, delete timer/announcements/blur,
      threshold-only character count, status region, stalled-send notice,
      em type sizes, dark Post edge, narrow Delete order, longer wash
- [x] Visual: two-leaf flap tiles with UI-face tabular digits (open zero),
      board one line at a 358px container with COMMENTS + status paired
      below that, amber only while live
- [x] Lazy SDK chunk: entry 14 KB gzip, SDK chunk 204 KB gzip, loaded at
      idle; README pins an exact CDN version
- [x] Type declarations with the tag-name map; widgets in
      `verify-package-exports.mjs`; CI builds widgets first

## Open

- Self review (`/self-review`) over the branch diff, then the PR
- A dashboard snippet and the CDN URL need a published release first
- Below a 340px container the board takes two lines (COMMENTS and the status
  stay together); a single line at a 320px phone would need shorter labels

## Decided

- Bundle: keep the SDK bundled, behind a 14 KB entry that lazy-loads it
- Long threads: newest 50 plus "Show N older comments" (50 at a time)
- Delete stays two-step (arm, then confirm) with no modal

## Out of scope

- Login, moderation, threading, Markdown, editing
- Dashboard snippet generation
