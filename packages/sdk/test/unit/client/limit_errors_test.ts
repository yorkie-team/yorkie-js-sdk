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

import { describe, it, expect, vi } from 'vitest';
import { ConnectError, Code as ConnectCode } from '@connectrpc/connect';
import { create } from '@bufbuild/protobuf';
import { ErrorInfoSchema } from '@yorkie-js/sdk/src/api/google/rpc/error_details_pb';
import yorkie from '@yorkie-js/sdk/src/yorkie';
import { Code } from '@yorkie-js/sdk/src/util/error';
import { logger } from '@yorkie-js/sdk/src/util/logger';

/**
 * `limitError` builds the `ResourceExhausted` ConnectError of a project limit
 * refusal, with the Yorkie code in the error detail metadata.
 */
function limitError(code: Code): ConnectError {
  const info = create(ErrorInfoSchema, { metadata: { code } });
  return new ConnectError(code, ConnectCode.ResourceExhausted, undefined, [
    { desc: ErrorInfoSchema, value: info },
  ]);
}

describe('handleConnectError for project limit errors', () => {
  it('does not retry ErrTooManyAttachments sent as ResourceExhausted', async () => {
    const client = new yorkie.Client({ rpcAddr: 'http://localhost' });

    expect(
      await (client as any).handleConnectError(
        limitError(Code.ErrTooManyAttachments),
      ),
    ).toBe(false);
  });

  it('retries ErrTooManySubscribers sent as ResourceExhausted without logging an error', async () => {
    const client = new yorkie.Client({ rpcAddr: 'http://localhost' });
    const spy = vi.spyOn(logger, 'error').mockImplementation(() => {});

    try {
      expect(
        await (client as any).handleConnectError(
          limitError(Code.ErrTooManySubscribers),
        ),
      ).toBe(true);
      // The Watch stream reconnects about every second while the document is
      // over the limit, so an error here would repeat for as long.
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});
