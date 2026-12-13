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
