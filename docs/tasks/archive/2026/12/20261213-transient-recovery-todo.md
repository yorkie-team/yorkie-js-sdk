# Recover React providers from a transient activate or attach failure

**Created**: 2026-12-13

Fixes #1594

Issue #1594. In `@yorkie-js/react`, one failed `activate()` or `attach()`
left `YorkieProvider` / `DocumentProvider` in a terminal error until the page
was reloaded. `Client.activate()` refreshed the token on a 401 but did not
resend, and the `useYorkieClient` cleanup never deactivated the client its
own effect created.

## Decisions

- **Classification lives in the SDK.** `isRetryableError(err)` is exported
  from `@yorkie-js/sdk`, side-effect free. Transport codes,
  `ErrUnauthenticated` and `ErrTooManySubscribers` retry; SDK misuse
  (`YorkieError`) and other server codes do not. Errors from outside the SDK
  (`authTokenInjector` rejecting, `fetch`) retry: that is the issue's main
  trigger.
- **Retry while mounted.** Backoff doubles from 1s to a 30s cap with jitter
  and has no attempt limit; `online` and `visibilitychange` (visible) cut the
  wait short. A non-retryable error stops until the app calls `retry()`.
- **`error` stays set while backing off**, and clears on success. No new
  `retrying` field.
- **`retry()`** is added to `useYorkie()`, the document store
  (`useDocument()`), and `useYorkieDoc()`. It retries now, whatever the
  error.
- **`activate()` resends once after a token refresh**, via
  `retryAfterTokenRefresh`, like `attach`. The other one-shot calls stay
  with #1564.

## Checklist

- [x] SDK: `isRetryableError` + unit tests
- [x] SDK: `activate()` through `retryAfterTokenRefresh`; unit test;
      `webhook_test.ts` contract updated
- [x] React: `useYorkieClient` cleanup deactivates the client it created,
      including one whose activate finishes after unmount; gate mirrors the
      SDK default (`deactivateOnUnload ?? !store`)
- [x] React: `useYorkieClient` retries with backoff; `retry()` on context
- [x] React: `useYorkieDocument` retries attach; `retry()` in the store;
      an attach in flight at cleanup is detached when it lands
- [x] React: `useYorkieDoc` exposes `retry()`
- [x] Docs: doc comments on `useYorkie`, `YorkieProvider`, `useDocument`
      say what is retried, for how long, and how to stop it
- [x] `pnpm verify:fast` green
- [x] Self review (max 3 rounds), logged in lessons

- [x] Unmount: the provider defers a plain `deactivate()` one task so
      children's detaches queue first (no keepalive while the page lives)
- [x] Attaches and detaches serialized per client and key (K → K2 → K)

## Out of scope

- Token refresh + resend for detach, remove, manual sync, deactivate,
  revisions, and `peekChannel` never refreshing the token on a 401: #1564.
- A client the SDK deactivated by itself, an attach answered
  `ErrDocumentAlreadyAttached` after a lost response, and two providers on
  one key detaching each other: #1596.
