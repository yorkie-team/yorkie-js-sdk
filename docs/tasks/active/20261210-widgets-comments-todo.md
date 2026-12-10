**Created**: 2026-12-10

# Widgets: `<yorkie-comments>`

Design: [widgets.md](../../design/widgets.md)

## Plan

- [x] Scaffold `packages/widgets` like `packages/react` (package.json with
      unpkg/jsdelivr fields, Vite lib build to one self-contained ES module,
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

## Open

- Self review (`/self-review`) over the branch diff, then the PR
- Bundle is 218 KB gzip, almost all SDK; decide whether that is acceptable
- Long threads render every comment; decide on a "show older" cut-off
- A dashboard snippet and the CDN URL need a published release first

## Out of scope

- Login, moderation, threading, Markdown, editing
- Dashboard snippet generation
