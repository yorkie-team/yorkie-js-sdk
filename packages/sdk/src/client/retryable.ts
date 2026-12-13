/*
 * Copyright 2026 The Yorkie Authors. All rights reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { ConnectError, Code as ConnectCode } from '@connectrpc/connect';
import { errorCodeOf } from '@yorkie-js/sdk/src/api/converter';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';

/**
 * `injectorErrors` holds what `authTokenInjector` rejected with, as the
 * client recorded it where it awaits the injector. Its class or code says
 * nothing about the SDK: an injector may reject with a `ConnectError` of its
 * own token client, whose code would otherwise read as a server refusal.
 */
const injectorErrors = new WeakSet<object>();

/**
 * `markInjectorError` records `err` as a rejection of `authTokenInjector` and
 * returns it, for the client to rethrow.
 */
export function markInjectorError(err: unknown): unknown {
  if (typeof err === 'object' && err !== null) {
    injectorErrors.add(err);
  }
  return err;
}

/**
 * `unretryableCodes` are the server codes for a request refused on its
 * content or on a project limit: the same request is refused again. They
 * are checked before the transport code, because the server sends some of
 * them as `ResourceExhausted`.
 */
const unretryableCodes: ReadonlyArray<string> = [
  Code.ErrDocumentSizeExceedsLimit,
  Code.ErrChangeTooLarge,
  Code.ErrTooManyAttachments,
];

/**
 * `isRetryableError` tells whether a failed one-shot call, such as
 * `Client.activate` or `Client.attach`, may succeed if the app calls it again
 * later without changing anything. It has no side effects: unlike the
 * client's internal error handling, it neither refreshes the auth token nor
 * deactivates the client, so bindings (such as `@yorkie-js/react`) can use it
 * to decide whether to schedule a retry.
 *
 * - A rejection of `authTokenInjector` (a token endpoint returning 5xx or
 *   429, a network blip, a device that just woke up) is retryable whatever
 *   its class, unless it is a `YorkieError` with a code other than
 *   `ErrUnauthenticated`: that is how an injector says the failure is final,
 *   such as a signed-out user.
 * - A `ConnectError` follows the client's own sync loop and Watch stream:
 *   transport failures (`Canceled`, `Unknown`, `ResourceExhausted`,
 *   `Unavailable`), `ErrUnauthenticated` (the token is refreshed on the next
 *   call) and `ErrTooManySubscribers` are retryable. Requests refused on
 *   their content or on a project limit (`ErrDocumentSizeExceedsLimit`,
 *   `ErrChangeTooLarge`, `ErrTooManyAttachments`), and every other server
 *   code, are not.
 * - A `YorkieError` is raised by the SDK itself on a misuse or an invalid
 *   state, which calling again does not fix; only `ErrUnauthenticated` is
 *   retryable.
 * - Any other error comes from outside the SDK, such as the platform's
 *   `fetch`. It is retryable.
 */
export function isRetryableError(err: unknown): boolean {
  if (err instanceof YorkieError) {
    return err.code === Code.ErrUnauthenticated;
  }

  if (typeof err === 'object' && err !== null && injectorErrors.has(err)) {
    return true;
  }

  if (err instanceof ConnectError) {
    const code = errorCodeOf(err);
    if (unretryableCodes.includes(code)) {
      return false;
    }

    if (
      err.code === ConnectCode.Canceled ||
      err.code === ConnectCode.Unknown ||
      err.code === ConnectCode.ResourceExhausted ||
      err.code === ConnectCode.Unavailable
    ) {
      return true;
    }

    return (
      code === Code.ErrUnauthenticated || code === Code.ErrTooManySubscribers
    );
  }

  return true;
}
