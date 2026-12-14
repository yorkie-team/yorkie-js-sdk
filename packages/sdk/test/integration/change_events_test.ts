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

import { describe, it, beforeAll, afterAll, assert } from 'vitest';
import axios from 'axios';
import express from 'express';
import type { Server } from 'http';

import yorkie, { SyncMode } from '@yorkie-js/sdk/src/yorkie';
import {
  toDocKey,
  testRPCAddr,
  testAPIID,
  testAPIPW,
  webhookAddr,
} from '@yorkie-js/sdk/test/integration/integration_helper';

// A server only delivers change events once it advertises the
// `change-events` capability, which servers before that release do not. The
// suite runs only when asked for, against a server known to have it:
//
//   TEST_CHANGE_EVENTS=true TEST_RPC_ADDR=http://127.0.0.1:<port> \
//     pnpm sdk exec vitest run test/integration/change_events_test.ts
//
// The webhook host defaults to the shared helper's guess, which assumes the
// repo's docker-compose server whenever that container is up. Set
// TEST_WEBHOOK_HOST when TEST_RPC_ADDR points at a server running elsewhere,
// e.g. TEST_WEBHOOK_HOST=127.0.0.1 for a server started on this host.
const enabled = process.env.TEST_CHANGE_EVENTS === 'true';
const webhookHost = process.env.TEST_WEBHOOK_HOST || webhookAddr;

const webhookPort = 3006;

type EventWebhookBody = {
  type: string;
  attributes: {
    key: string;
    issuedAt: string;
    id: string;
    serverSeq: number;
    clientSeq: number;
    actor: string;
    subject?: string;
    event: { type: string; payload: unknown };
  };
};

describe.runIf(enabled)('Change events', () => {
  const received: Array<EventWebhookBody> = [];
  let server: Server;
  let apiKey: string;

  beforeAll(async () => {
    const app = express();
    app.post('/event-webhook', express.json(), (req, res) => {
      received.push(req.body as EventWebhookBody);
      res.status(200).send();
    });
    await new Promise<void>((resolve) => {
      server = app.listen(webhookPort, () => resolve());
    });

    const login = await axios.post(
      `${testRPCAddr}/yorkie.v1.AdminService/LogIn`,
      { username: testAPIID, password: testAPIPW },
    );
    const headers = { Authorization: `Bearer ${login.data.token}` };
    const created = await axios.post(
      `${testRPCAddr}/yorkie.v1.AdminService/CreateProject`,
      { name: `change-events-${Date.now()}` },
      { headers },
    );
    apiKey = created.data.project.publicKey;
    await axios.post(
      `${testRPCAddr}/yorkie.v1.AdminService/UpdateProject`,
      {
        id: created.data.project.id,
        fields: {
          event_webhook_url: `http://${webhookHost}:${webhookPort}/event-webhook`,
          event_webhook_events: { events: ['DocumentChangeEvent'] },
          event_webhook_max_retries: 0,
        },
      },
      { headers },
    );
  });

  afterAll(() => {
    server?.close();
  });

  it('delivers each event of a pushed change through the event webhook', async ({
    task,
  }) => {
    const client = new yorkie.Client({ rpcAddr: testRPCAddr, apiKey });
    await client.activate();
    const docKey = toDocKey(`${task.name}-${Date.now()}`);
    const doc = new yorkie.Document<{ k?: string }>(docKey);
    await client.attach(doc, { syncMode: SyncMode.Manual });

    assert.isTrue(doc.supportsChangeEvents());

    doc.update(
      (root) => {
        root.k = 'v';
      },
      {
        message: 'mention',
        events: [
          {
            type: 'comment.mention',
            payload: { threadId: 't1', recipientUserIds: ['u2'] },
          },
          { type: 'thread.resolved', payload: { threadId: 't1' } },
        ],
      },
    );
    const clientSeq = doc.getChangeID().getClientSeq();
    await client.sync();

    const deadline = Date.now() + 10000;
    let mine: Array<EventWebhookBody> = [];
    while (Date.now() < deadline) {
      mine = received.filter(
        (b) => b.type === 'DocumentChangeEvent' && b.attributes.key === docKey,
      );
      if (mine.length >= 2) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    // The actor stamped on the change, which is not necessarily the client
    // ID: a client attaching with a stable key pushes under a derived actor.
    const actor = doc.getChangeID().getActorID();
    assert.deepEqual(
      mine.map((b) => ({
        id: b.attributes.id,
        actor: b.attributes.actor,
        clientSeq: b.attributes.clientSeq,
        event: b.attributes.event,
      })),
      [
        {
          id: `${docKey}:${actor}:${clientSeq}:0`,
          actor,
          clientSeq,
          event: {
            type: 'comment.mention',
            payload: { threadId: 't1', recipientUserIds: ['u2'] },
          },
        },
        {
          id: `${docKey}:${actor}:${clientSeq}:1`,
          actor,
          clientSeq,
          event: { type: 'thread.resolved', payload: { threadId: 't1' } },
        },
      ],
    );
    // No auth webhook is registered, so there is no subject.
    assert.isUndefined(mine[0].attributes.subject);
    assert.isAbove(mine[0].attributes.serverSeq, 0);

    // An undo is a change of its own and carries no events.
    doc.history.undo();
    await client.sync();
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(
      received.filter(
        (b) => b.type === 'DocumentChangeEvent' && b.attributes.key === docKey,
      ).length,
      2,
    );

    await client.detach(doc);
    await client.deactivate();
    // Covers activation, sync, up to 10 s of polling for the deliveries, the
    // 1 s undo check, and cleanup; CI's default is 5 s.
  }, 30_000);
});
