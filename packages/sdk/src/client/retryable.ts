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
 * `isRetryableError` tells whether a failed one-shot call, such as
 * `Client.activate` or `Client.attach`, may succeed if the app calls it again
 * later without changing anything. It has no side effects: unlike the
 * client's internal error handling, it neither refreshes the auth token nor
 * deactivates the client, so bindings (such as `@yorkie-js/react`) can use it
 * to decide whether to schedule a retry.
 *
 * - A `ConnectError` follows the client's own sync loop and Watch stream:
 *   transport failures (`Canceled`, `Unknown`, `ResourceExhausted`,
 *   `Unavailable`), `ErrUnauthenticated` (the token is refreshed on the next
 *   call) and `ErrTooManySubscribers` are retryable. Writes refused on their
 *   content, and every other server code, are not.
 * - A `YorkieError` is raised by the SDK itself on a misuse or an invalid
 *   state, which calling again does not fix; only `ErrUnauthenticated` is
 *   retryable.
 * - Any other error comes from outside the SDK: `authTokenInjector`
 *   rejecting (a token endpoint returning 5xx or 429, a network blip, a
 *   device that just woke up) or the platform's `fetch`. It is retryable.
 */
export function isRetryableError(err: unknown): boolean {
  if (err instanceof ConnectError) {
    const code = errorCodeOf(err);
    if (
      code === Code.ErrDocumentSizeExceedsLimit ||
      code === Code.ErrChangeTooLarge
    ) {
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

  if (err instanceof YorkieError) {
    return err.code === Code.ErrUnauthenticated;
  }

  return true;
}
