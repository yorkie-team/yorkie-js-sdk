# Dependabot Security Bump (2026-12)

**Created**: 2026-12-12

Resolve the 52 open Dependabot alerts on `yorkie-team/yorkie-js-sdk`. Same
shape as #1348 and #1511: bump direct dependencies where the vulnerable
package is declared, pin transitive ones through bounded root
`pnpm.overrides`, and fix `scripts/agent` through its own lockfile.

None of the alerts reach a published package at runtime. `@yorkie-js/sdk`
ships only `@bufbuild/protobuf` and `@connectrpc/*`.

## Direct dependency bumps

- [x] `next` / `eslint-config-next` 16.4.3 → 16.4.5 in the three
      `examples/nextjs-*` (6 advisories × 3 examples + lockfile)

## Transitive overrides

- [x] Add `cross-spawn@>=7.0.0 <7.1.1` → `>=7.1.1 <8.0.0` (1 critical, 2 high;
      eslint and `@expo/spawn-async` held 7.0.6)
- [x] Raise `follow-redirects` → `>=1.16.2`, `qs` → `>=6.16.1`,
      `ws` → `>=8.23.0`, each still bounded to its major

## npm sub-project

- [x] `scripts/agent`: `cross-spawn` 7.0.6 → 7.1.2, `hono` 4.13.14 → 4.13.24,
      `@hono/node-server` 2.1.5 → 2.1.11 (`npm audit fix`, 10 alerts). The
      lockfile belongs to the shared harness core and is listed in
      `MANIFEST.sha256`, so it is fixed in yorkie first and synced down with
      `sync.mjs` (yorkie#2449, 11d56188)

## Verification

- [x] `pnpm install --frozen-lockfile`
- [x] `pnpm verify:fast`
- [x] `pnpm sdk build:docs` (typedoc, the minimatch 9/10 consumer)
- [x] Next.js example builds (presence, scheduler, todolist)
- [x] `scripts/agent`: `npm audit` 0, `npm test` 1446/1446, `test:repo` passes
- [x] `pnpm audit`: 23 → 10, no high or critical left; the rest is the
      unfixable set below
- [x] SDK integration suite — CI, passed on rerun (see lessons)

## Known unfixable / deliberately left

- `css-what < 8.1.0` (3): only reached through svgo 2.8.4 → css-select 4.
  css-what 8 is ESM-only and two majors past css-select 4's `^6`; even svgo
  4.1.0 stays on css-what 7. Dev-only (plasmo's parcel, `@svgr/plugin-svgo`)
- `minimatch < 11.0.8` (2): no 9.x or 10.x backport. Forcing 11 breaks
  typedoc 0.28 (`mini.matchOne is not a function`), and typedoc latest still
  depends on `^10.2.5`. Dev-only, trusted patterns
- `@parcel/reporter-dev-server` 2.9.3: plasmo 0.90.5 (latest) pins
  `@parcel/core@2.9.3`, and 2.16.4 declares `engines.parcel ^2.16.4`. Runs only
  under `plasmo dev`
- `quill = 2.0.3`, `elliptic <= 6.6.1`: no patched release. quill is only in
  the private `vanilla-quill` example, which never calls the HTML export;
  elliptic comes through `vite-plugin-node-polyfills` in `schema`, which never
  imports `crypto`
