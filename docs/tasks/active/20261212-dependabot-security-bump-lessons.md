# Dependabot Security Bump (2026-12) — Lessons

**Created**: 2026-12-12

## `scripts/agent` is no longer ours to bump

Since the harness core was shared (2026-11), `scripts/agent/package-lock.json`
is listed in `MANIFEST.sha256`. An `npm audit fix` here passes `npm audit`
and the suite's functional tests, but `manifest.test.mjs` fails two tests
("the core matches its manifest"). Rebuilding the manifest locally would only
move the failure to the upstream digest check. Fix the lockfile in yorkie,
then sync. yorkie carried the same 10 alerts on a byte-identical lockfile.

## Check the consumer before forcing a new major

A `minimatch` override to 11 passed install, lint and `verify:fast`, and only
broke in `pnpm sdk build:docs`: typedoc calls `matchOne()`, which minimatch 11
removed. `verify:fast` doesn't run typedoc, so run the build of every direct
consumer of an overridden package before keeping a major-crossing override.

## Clear `.next/` before `test:repo`

After a local `next build`, `test:repo` failed with
"examples/nextjs-presence/.next is a workspace project the lockfile does not
list". `next build` leaves a `package.json` under `.next/`, and the install
checker walks it as a workspace. The directory is gitignored and CI never has
it, so delete it rather than reading this as a sync problem. The file also
runs past the npm script's 60s timeout on a loaded laptop; pass a longer
`--test-timeout` locally.

## A flaky webhook test, not this change

The first CI run failed `webhook_test.ts` "should keep reconnecting watch
document when a token refresh fails" (`k1` undefined after `Synced`). The
`sync` subscription starts before `doc2.update`, so an earlier `Synced` can
satisfy `waitFor` before the change arrives. It passed on rerun. This PR
changes no SDK runtime dependency.
