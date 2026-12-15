# Lessons: move the workspace to pnpm 12

**Created**: 2026-12-15

- The `@buf` package was the only lockfile entry without an integrity hash,
  and the agent checker carried an exception just for it. Vendoring the one
  `.proto` it supplied removed both; the generated descriptor is byte-equal
  to the package's (`fileDesc(...)` compared).
- `git grep ... | head -40` hid seven test files that imported the package;
  the SDK build found them. Search without a cap before declaring a
  reference gone.
- `scripts/test/harness-hooks.test.mjs` derives the generated set from the
  tree, so it caught that the edit guard did not cover the new `_pb.ts`.
- Locally on Node 24.14, `offline_persist_sync_test.ts` and
  `persist_disabled_test.ts` failed 23 tests ("already open in another tab")
  on `main` as well. I first called it local noise because "CI on 24.x
  passes" — wrong: CI's `build` job, the one that runs unit tests, was
  22.x only; 24.x ran only `package-exports`. Node 24.5 added the Web Locks
  API, so the session guard became a real, process-wide lock, and those two
  test helpers attached one key per test without detaching. Fixed in this
  branch: the helpers inject a no-op lock (as the integration test already
  did), `build` runs on 24.x too, and the comments that said the guard is a
  no-op in Node now say from which version it is not.
- pnpm 12 is a native binary. The `pnpm` npm package is a launcher that
  fetches `@pnpm/exe.<target>`, so the agent action pins that tarball.
- pnpm 12 no longer has `manage-package-manager-versions`; the flag was
  silently ignored. With a branch pinning 12.28.0, `--pm-on-fail=error`
  failed with `BAD_PM_VERSION` before fetching anything (checked with the
  12.29.0 darwin binary).
- pnpm 12 reads only auth, registry and network settings from `.npmrc`:
  `engine-strict=true` there had stopped applying (`pnpm config get` said
  `undefined`). It now lives in `pnpm-workspace.yaml`.
- The lockfile gains a first YAML document that locks pnpm itself
  (`packageManagerDependencies`, `configDependencies`). The strict reader
  stays single-document; `readLockfile` splits exactly two.
- Each new checker rule was disabled in turn; the harness suite failed for
  all nine.

## Self review

- Round 1 (general-purpose reviewer subagent, correctness and tests): no
  Critical or Important findings, so the loop stopped. Took the Minor ones:
  the `allowBuilds` count (seven packages, nine versions — "nine" in the
  commit message counts versions), `PEERS` no longer allows `+`
  (mutation-checked), and tests for another pnpm's platform build, a
  specifier-only change, a `+` peer suffix, a check with no pinned version,
  and the workspace settings the allow-list exists to keep off, by name.
  Left for the PR: the real-container test and the linux-x64 binary run
  only on Linux CI.
- Round 2 (general-purpose reviewer subagent, design fit and blast radius,
  run after the Node 24 commit): two Important. CONTRIBUTING still said
  pnpm 9.6+ and Node 18+ — fixed. Node 24.5+ consumers got no note of the
  now-real session guard, and its error spoke only of tabs — a CHANGELOG
  line and "another tab or another client of this process". Minor taken:
  Codecov and the benchmark run on 22.x only, so the 24.x leg adds tests,
  not uploads; maintainer-merge names `build (24.x)`; a test of the
  runtime's own lock on Node 24.5+; the vendored proto's source recorded
  (`buf.build/googleapis/googleapis` commit `8ac61b9e5023…`, 2026-10-15 —
  newer than the package's 2025-11-26 build, hence "Copyright 2026"; the
  descriptor is byte-equal). Deferred to Open: watching the first release
  under pnpm 12, and a shared no-op lock helper.
- Round 3 (general-purpose reviewer subagent, security and docs): no
  Critical; the install boundary and the runner PATH launcher held. One
  Important: the agent harness config still named only `yorkie/v1` as
  generated, so the review diff carried 662 generated lines and the fixer
  prompt called every `.proto` a server copy — `diffExcludes`, the
  generated-code note, its test and `repo.snapshot.json` now name
  `google/rpc` too. Minor taken: dropped the unverified corepack clause
  from CONTRIBUTING, the CHANGELOG line says the guard was process-wide
  since it shipped and that the API key is part of the lock, and the design
  doc quotes the new error. Deferred: pinning `pnpm/action-setup` to a
  commit SHA in the publish workflows (`@v4` was a tag too). Loop stopped at
  the 3-round bound.
- CI on the PR, first run: three findings local runs could not show.
  The UTF-8 harness test, skipped on macOS, still called `checkInputs`
  without the pnpm version, so Linux refused it for that instead of for
  the name. A tests-only skip on one OS hides the call sites a signature
  change has to reach: grep every caller, not only the ones that ran.
  `build (24.x)` was cancelled by the matrix's fail-fast when 22.x failed;
  `fail-fast: false` now lets each leg report. The 22.x failure was the
  known webhook flake #1588; it passed on the next run.
- CodeRabbit added three that held: the README's upgrade steps left out
  regenerating the lockfile, the pins test missed a `version` input after
  a blank line, and CLAUDE.md still called every `.proto` a server copy.
