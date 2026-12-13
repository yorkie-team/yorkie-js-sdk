# Lessons: recover React providers from a transient failure

**Created**: 2026-12-13

## Investigation

- Four claims of #1594 confirmed with failing unit tests on `64f6f788`
  (React mocks `@yorkie-js/sdk`; SDK stubs `rpcClient`), no server needed.
- `client.has()` only sees `attachmentMap`, so a cleanup that runs while an
  attach is in flight skips the detach; the attach then lands with no owner.
- The `deactivateOnUnload !== false` gate in `useYorkieClient` never mattered
  because the cleanup never saw a client. Fixing the cleanup makes it matter,
  and it ignored the SDK default (false when a `store` is set).

## Self review

### Round 1 (three reviewers: lifecycle, SDK interplay, API and tests)

No blocking finding. Fixed:

- Unmount ran the provider's keepalive deactivate before any child queued
  its detach (React cleans up a deleted subtree parent first), so unsynced
  changes rode on a keepalive request: lost offline or above 64 KiB. Now a
  plain `deactivate()` one task later, queued behind the detaches.
- A client and `docKey` swapped in one render stored `ErrClientNotActivated`
  from the outgoing client. It now waits a 1 s grace that a swap cancels;
  with no replacement client it still surfaces.
- K → K2 → K before `detach(K)` settled hit `ErrAlreadyAttached` (also on
  main). Pending attach and detach are tracked per client and key.
- `retryDelay` / `scheduleRetry` had no tests of their own.

Left as follow-ups (issues filed before merge):

- `retry()` cannot bring back a client the SDK deactivated itself
  (`ErrClientNotActivated` / `ErrClientNotFound` from housekeeping).
- An attach whose response was lost is answered `ErrDocumentAlreadyAttached`
  on every retry; the comment above the duplicate-attach guard in
  `client.ts` still describes older servers.

Kept on purpose:

- A rejected `authTokenInjector` is retried while mounted, with no cap: the
  issue's main trigger. Doc comments say how to stop it.
- A client with a `store` is not deactivated on unmount, matching the SDK's
  `deactivateOnUnload` default.
- `webhook_test.ts` ran green (15/15) against a throwaway server on 18080.

### Round 2 (one reviewer on the round 1 fixes)

- On an option change with the document still mounted, the one-task
  deactivate timer could fire before the commit that runs the child's
  detach, dropping unpushed changes. A replaced client is now deactivated
  from a provider effect keyed on `client` and `loading`; unmount keeps the
  timer. The ordering test fails on the previous commit.
- Pre-existing, left for the follow-up: with two providers on one key, the
  one that failed with `ErrAlreadyAttached` detaches the other's document
  on unmount, because the cleanup checks `client.has(key)`.

### CI

- `package-exports` failed: a react test imported `@yorkie-js/sdk/src/...`,
  which widened tsc's `rootDir` (tsconfig includes `test`) and emptied the
  rolled-up `.d.ts`. `verify:fast` does not run `verify:exports`; run it
  (after building all published packages) when a test imports across
  packages.

### Round 3 (final, one reviewer on the round 2 fix)

- The round 2 ordering holds for an option change, an option change then
  unmount, `activate` turning false, StrictMode and a late activate.
- Fixed: when the new client's activate rejects before React renders the
  `loading` update, both updates batch away and only `error` changes; the
  retired client stayed activated. `error` joins the flush effect's deps.
  The added test passes either way under `act`, which renders `loading`
  first; the scenario was traced by reading, not reproduced.
- Stopped here: three rounds, the last one finding only this.

### CodeRabbit (after the three rounds)

Three findings, all confirmed and fixed:

- The server sends `ErrTooManyAttachments` as `ResourceExhausted`, which
  `isRetryableError` retried as a transport failure. Content and limit
  codes are now checked first. The unit test had modelled it as
  `FailedPrecondition`: check the server's mapping before writing an error
  fixture.
- An injector rejecting with a `ConnectError` of its own (a token API that
  is a Connect service) was classified by its code. The client now records
  injector rejections where it awaits the injector.
- `retry()` batched with a key change counted as a retry of the new key and
  kept the old key's error. A run is a retry only when `attempt` alone
  changed.
