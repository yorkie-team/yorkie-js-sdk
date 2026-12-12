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
