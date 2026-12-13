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

import { describe, it, expect } from 'vitest';
import { ConnectError, Code as ConnectCode } from '@connectrpc/connect';
import { create } from '@bufbuild/protobuf';
import { ErrorInfoSchema } from '@buf/googleapis_googleapis.bufbuild_es/google/rpc/error_details_pb';
import { isRetryableError } from '@yorkie-js/sdk/src/yorkie';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';

/**
 * `yorkieError` builds a server-style error carrying the given Yorkie code in
 * the error detail metadata where `errorCodeOf` reads it.
 */
function yorkieError(code: string, connectCode: ConnectCode): ConnectError {
  const info = create(ErrorInfoSchema, { metadata: { code } });
  return new ConnectError(code, connectCode, {}, [
    { desc: ErrorInfoSchema, value: info },
  ]);
}

describe('isRetryableError', () => {
  it('retries the transport failures', () => {
    for (const code of [
      ConnectCode.Canceled,
      ConnectCode.Unknown,
      ConnectCode.ResourceExhausted,
      ConnectCode.Unavailable,
    ]) {
      expect(isRetryableError(new ConnectError('down', code))).toBe(true);
    }
  });

  it('does not retry a write refused on its content', () => {
    // The server sends both as `ResourceExhausted`, a transport code that
    // is otherwise retried.
    for (const code of [
      Code.ErrDocumentSizeExceedsLimit,
      Code.ErrChangeTooLarge,
    ]) {
      expect(
        isRetryableError(yorkieError(code, ConnectCode.ResourceExhausted)),
      ).toBe(false);
    }
  });

  it('retries ErrUnauthenticated and ErrTooManySubscribers', () => {
    // Neither Connect code is a transport one, so the Yorkie code decides.
    expect(
      isRetryableError(
        yorkieError(Code.ErrUnauthenticated, ConnectCode.Unauthenticated),
      ),
    ).toBe(true);
    expect(
      isRetryableError(
        yorkieError(Code.ErrTooManySubscribers, ConnectCode.FailedPrecondition),
      ),
    ).toBe(true);
  });

  it('does not retry any other server error', () => {
    expect(
      isRetryableError(
        yorkieError(Code.ErrPermissionDenied, ConnectCode.PermissionDenied),
      ),
    ).toBe(false);
    expect(
      isRetryableError(
        yorkieError(Code.ErrTooManyAttachments, ConnectCode.FailedPrecondition),
      ),
    ).toBe(false);
    expect(
      isRetryableError(
        yorkieError(Code.ErrClientNotFound, ConnectCode.NotFound),
      ),
    ).toBe(false);
    expect(
      isRetryableError(new ConnectError('bad', ConnectCode.InvalidArgument)),
    ).toBe(false);
  });

  it('does not retry an SDK misuse, except ErrUnauthenticated', () => {
    expect(
      isRetryableError(new YorkieError(Code.ErrClientNotActivated, 'inactive')),
    ).toBe(false);
    expect(
      isRetryableError(new YorkieError(Code.ErrUnauthenticated, 'no token')),
    ).toBe(true);
  });

  it('retries an error from outside the SDK', () => {
    // `authTokenInjector` rejecting, or the platform's `fetch` failing.
    expect(isRetryableError(new Error('token api unavailable'))).toBe(true);
    expect(isRetryableError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isRetryableError('signed out')).toBe(true);
  });
});
