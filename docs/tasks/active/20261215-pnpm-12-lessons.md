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
  `persist_disabled_test.ts` fail 23 tests ("already open in another tab")
  on `main` as well; CI on 24.x passes. Unrelated to this change.
