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

// @vitest-environment jsdom

import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import yorkie, { JSONArray } from '@yorkie-js/sdk/src/yorkie';
import {
  DocEventType,
  DocStatus,
  DocSyncStatus,
  type DocEvent,
} from '@yorkie-js/sdk/src/document/document';
import {
  isDocEventForReplay,
  isDocNotificationEvent,
} from '@yorkie-js/sdk/src/devtools/types';
import {
  setRecordingLimits,
  teardownDevtools,
} from '@yorkie-js/sdk/src/devtools';
import type { DocEventsForReplay } from '@yorkie-js/sdk/src/devtools/types';
import pkg from '../../package.json';
import {
  EventSourceDevPanel,
  EventSourceSDK,
  type FullSDKToPanelMessage,
  type PanelToSDKMessage,
} from '@yorkie-js/sdk/src/devtools/protocol';

type TestDoc = { key?: string };

// NOTE(hackerwins): A document keeps its window `message` listener and its
// subscription until `teardownDevtools` releases them, so every document built
// earlier in this file keeps answering the panel. Each case therefore uses its
// own doc keys and every assertion filters the captured messages by those keys
// instead of counting them.
const captured: Array<FullSDKToPanelMessage> = [];

const capture = (event: MessageEvent) => {
  if (event.data?.source === EventSourceSDK) {
    captured.push(event.data);
  }
};

// NOTE(hackerwins): jsdom leaves `event.source` null on `window.postMessage`,
// while a browser sets it to the posting window. `setupDevtools` rejects
// anything whose source is not this window, so the event is constructed
// directly to reproduce what the browser delivers.
const postFromPanel = (message: PanelToSDKMessage) => {
  window.dispatchEvent(
    new MessageEvent('message', {
      data: { source: EventSourceDevPanel, ...message },
      source: window,
    }),
  );
};

/**
 * `postFromFrame` imitates a child frame posting to this window: same payload,
 * but a source that is not this window.
 */
const postFromFrame = (message: PanelToSDKMessage) => {
  window.dispatchEvent(
    new MessageEvent('message', {
      data: { source: EventSourceDevPanel, ...message },
      source: null,
    }),
  );
};

/**
 * `flush` waits for the messages posted so far, and the answers they trigger,
 * to be delivered. jsdom dispatches `postMessage` as a task.
 */
const flush = async () => {
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const newDoc = (key: string) =>
  new yorkie.Document<TestDoc>(key, { enableDevtools: true });

const notificationsOf = <T extends FullSDKToPanelMessage['msg']>(
  msg: T,
  docKey: string,
) =>
  captured.filter(
    (m): m is Extract<FullSDKToPanelMessage, { msg: T }> =>
      m.msg === msg && 'docKey' in m && m.docKey === docKey,
  );

const keysOf = (msg: string, docKeys: Array<string>) =>
  captured
    .filter((m) => m.msg === msg && 'docKey' in m && docKeys.includes(m.docKey))
    .map((m) => ('docKey' in m ? m.docKey : ''));

describe('Devtools bridge with multiple documents', () => {
  beforeAll(() => {
    window.addEventListener('message', capture);
  });

  beforeEach(() => {
    captured.length = 0;
  });

  afterEach(async () => {
    // NOTE(hackerwins): Return every document on the page, including the ones
    // built by earlier cases, to the 'disconnected' state.
    postFromPanel({ msg: 'devtools::disconnect' });
    await flush();
    captured.length = 0;
    setRecordingLimits();
  });

  it('announces every document on connect', async () => {
    const keyA = 'devtools-connect-a';
    const keyB = 'devtools-connect-b';
    newDoc(keyA);
    newDoc(keyB);
    await flush();

    captured.length = 0;
    postFromPanel({ msg: 'devtools::connect' });
    await flush();

    expect(keysOf('doc::available', [keyA, keyB]).sort()).toEqual([keyA, keyB]);
  });

  it('answers devtools::subscribe only for the subscribed document', async () => {
    const keyA = 'devtools-subscribe-a';
    const keyB = 'devtools-subscribe-b';
    newDoc(keyA);
    newDoc(keyB);
    postFromPanel({ msg: 'devtools::connect' });
    await flush();

    captured.length = 0;
    postFromPanel({ msg: 'devtools::subscribe', docKey: keyA });
    await flush();

    expect(keysOf('doc::sync::full', [keyA, keyB])).toEqual([keyA]);
  });

  it('streams partial syncs only for the subscribed document', async () => {
    const keyA = 'devtools-partial-a';
    const keyB = 'devtools-partial-b';
    const docA = newDoc(keyA);
    const docB = newDoc(keyB);
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    postFromPanel({ msg: 'devtools::subscribe', docKey: keyA });
    await flush();

    captured.length = 0;
    docA.update((root) => {
      root.key = 'a1';
    });
    docB.update((root) => {
      root.key = 'b1';
    });
    await flush();
    expect(keysOf('doc::sync::partial', [keyA, keyB])).toEqual([keyA]);

    // Subscribing to the other document is an implicit unsubscribe.
    postFromPanel({ msg: 'devtools::subscribe', docKey: keyB });
    await flush();

    captured.length = 0;
    docA.update((root) => {
      root.key = 'a2';
    });
    docB.update((root) => {
      root.key = 'b2';
    });
    await flush();
    expect(keysOf('doc::sync::partial', [keyA, keyB])).toEqual([keyB]);
  });

  it('announces a document created while the panel is connected', async () => {
    const keyA = 'devtools-late-a';
    const keyLate = 'devtools-late-b';
    newDoc(keyA);
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    postFromPanel({ msg: 'devtools::subscribe', docKey: keyA });
    await flush();

    captured.length = 0;
    newDoc(keyLate);
    await flush();

    expect(keysOf('doc::available', [keyLate])).toEqual([keyLate]);
    expect(captured.some((m) => m.msg === 'refresh-devtools')).toBe(false);
  });

  it('hands a reused document key to the newest instance', async () => {
    const key = 'devtools-reuse-a';
    const stale = newDoc(key);
    stale.update((root) => {
      root.key = 'from the stale instance';
    });
    await flush();

    // NOTE(hackerwins): A remount constructs a second Document under the same
    // key. The first one is unreachable from the application at this point.
    newDoc(key);
    postFromPanel({ msg: 'devtools::connect' });
    await flush();

    captured.length = 0;
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();

    // Only the live instance answers, and it answers with its own empty log
    // rather than the events the discarded instance recorded.
    const fullSyncs = captured.filter(
      (m) => m.msg === 'doc::sync::full' && 'docKey' in m && m.docKey === key,
    );
    expect(fullSyncs).toHaveLength(1);
    expect((fullSyncs[0] as { events: Array<unknown> }).events).toEqual([]);
  });

  it('keeps a reused key with the Document that is attached', async () => {
    const key = 'devtools-attached-holds-a';
    // NOTE(chacha912): The Document the page ends up using attaches first.
    const live = newDoc(key);
    live.applyStatus(DocStatus.Attached);
    live.update((root) => {
      root.key = 'from the live instance';
    });
    await flush();

    // NOTE(chacha912): React's development double-render builds a second
    // Document under the same key and throws it away. Whichever of the two is
    // built last is decided by network timing, so construction order must not
    // take the key away from the one that is attached.
    const discarded = newDoc(key);
    postFromPanel({ msg: 'devtools::connect' });
    await flush();

    captured.length = 0;
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();
    expect(notificationsOf('doc::sync::full', key)).toHaveLength(1);
    expect(
      notificationsOf('doc::sync::full', key)[0].events.length,
    ).toBeGreaterThan(0);

    // NOTE(chacha912): The discarded Document attaches and leaves again, the
    // shape of a connection that resolves after its effect was cancelled. The
    // key has to come back to the Document that is still attached.
    captured.length = 0;
    discarded.applyStatus(DocStatus.Attached);
    await flush();
    discarded.applyStatus(DocStatus.Detached);
    await flush();
    expect(notificationsOf('doc::unavailable', key)).toHaveLength(0);

    captured.length = 0;
    live.update((root) => {
      root.key = 'still recording';
    });
    await flush();
    expect(notificationsOf('doc::sync::partial', key)).toHaveLength(1);
  });

  it('keeps the recording when another Document attaches under the key', async () => {
    const key = 'devtools-duplicate-attach-a';
    const live = newDoc(key);
    live.applyStatus(DocStatus.Attached);
    live.update((root) => {
      root.key = 'from the live instance';
    });
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();
    expect(
      notificationsOf('doc::sync::full', key)[0].events.length,
    ).toBeGreaterThan(0);

    // NOTE(chacha912): A second Document of the same key attaches — a remount
    // whose predecessor has not finished detaching, or two clients inside one
    // page. Taking the key over here would hand the panel an empty recording
    // in place of the history the user is watching.
    captured.length = 0;
    const second = newDoc(key);
    second.applyStatus(DocStatus.Attached);
    await flush();
    expect(notificationsOf('doc::sync::full', key)).toHaveLength(0);

    captured.length = 0;
    live.update((root) => {
      root.key = 'still recording';
    });
    await flush();
    expect(notificationsOf('doc::sync::partial', key)).toHaveLength(1);
  });

  it('releases the key and stops answering once torn down', async () => {
    const key = 'devtools-teardown-a';
    const doc = newDoc(key);
    doc.applyStatus(DocStatus.Attached);
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();

    captured.length = 0;
    teardownDevtools(doc);
    await flush();
    expect(notificationsOf('doc::unavailable', key)).toHaveLength(1);

    // The Document the page threw away keeps neither its subscription nor its
    // window listener, so nothing it does reaches the panel any more.
    captured.length = 0;
    doc.update((root) => {
      root.key = 'after the teardown';
    });
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    expect(notificationsOf('doc::sync::partial', key)).toHaveLength(0);
    expect(notificationsOf('doc::available', key)).toHaveLength(0);
  });

  it('hands the key to the surviving Document when one is torn down', async () => {
    const key = 'devtools-teardown-successor-a';
    const discarded = newDoc(key);
    discarded.applyStatus(DocStatus.Attached);
    const live = newDoc(key);
    live.applyStatus(DocStatus.Attached);
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();

    captured.length = 0;
    teardownDevtools(discarded);
    await flush();
    expect(notificationsOf('doc::unavailable', key)).toHaveLength(0);

    captured.length = 0;
    live.update((root) => {
      root.key = 'still recording';
    });
    await flush();
    expect(notificationsOf('doc::sync::partial', key)).toHaveLength(1);
  });

  it('answers a subscribe for a key no Document holds', async () => {
    const key = 'devtools-ownerless-a';
    const doc = newDoc(key);
    doc.applyStatus(DocStatus.Attached);
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    doc.applyStatus(DocStatus.Detached);
    await flush();

    // NOTE(chacha912): The panel can ask for a key whose Documents have all
    // detached, because its subscribe and the `doc::unavailable` that removes
    // the key cross. A subscribe nobody answers leaves the panel waiting with
    // neither a full sync nor an error.
    captured.length = 0;
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();
    expect(notificationsOf('doc::sync::full', key)).toHaveLength(1);
  });

  it('stops announcing a document that left the page', async () => {
    const key = 'devtools-left-page-a';
    const doc = newDoc(key);
    doc.applyStatus(DocStatus.Attached);
    // NOTE(chacha912): Document-scoped messages only travel once a panel has
    // announced itself, so the case has to connect before it can observe one.
    postFromPanel({ msg: 'devtools::connect' });
    await flush();

    captured.length = 0;
    doc.applyStatus(DocStatus.Detached);
    await flush();
    expect(notificationsOf('doc::unavailable', key)).toHaveLength(1);

    captured.length = 0;
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    expect(notificationsOf('doc::available', key)).toHaveLength(0);
  });

  it('ignores panel messages that did not come from this window', async () => {
    const key = 'devtools-foreign-source-a';
    newDoc(key);
    await flush();

    captured.length = 0;
    postFromFrame({ msg: 'devtools::connect' });
    await flush();
    expect(keysOf('doc::available', [key])).toEqual([]);

    // The same message from this window is accepted, so the rejection above is
    // the source check and not a broken payload.
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    expect(keysOf('doc::available', [key])).toEqual([key]);
  });

  it('reports a non-replayable event on the notification channel', async () => {
    const key = 'devtools-notification-a';
    const doc = newDoc(key);
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();

    captured.length = 0;
    doc.publish([
      {
        type: DocEventType.LocalChangesDropped,
        value: { reason: 'epoch-reanchor', changes: [] },
      },
    ]);
    await flush();

    const notified = notificationsOf('doc::notification::partial', key);
    expect(notified.length).toBe(1);
    expect(notified[0].notification.event.type).toBe(
      DocEventType.LocalChangesDropped,
    );
    expect(notified[0].notification.timestamp).toBeTypeOf('number');
    // NOTE(hackerwins): The event must not reach the replay pipeline, which
    // cannot apply it.
    expect(keysOf('doc::sync::partial', [key])).toEqual([]);
  });

  it('replays the recorded notifications on the next subscribe', async () => {
    const keyA = 'devtools-notification-full-a';
    const keyB = 'devtools-notification-full-b';
    const docA = newDoc(keyA);
    newDoc(keyB);
    postFromPanel({ msg: 'devtools::connect' });
    await flush();

    docA.publish([
      {
        type: DocEventType.AuthError,
        value: { reason: 'token expired', method: 'PushPull' },
      },
    ]);
    await flush();

    captured.length = 0;
    postFromPanel({ msg: 'devtools::subscribe', docKey: keyA });
    await flush();

    const full = notificationsOf('doc::notification::full', keyA);
    expect(full.length).toBe(1);
    expect(full[0].notifications.map((n) => n.event.type)).toEqual([
      DocEventType.AuthError,
    ]);
    // NOTE(hackerwins): Only the subscribed document answers.
    expect(notificationsOf('doc::notification::full', keyB)).toEqual([]);
  });

  it('records status transitions rather than every restatement', async () => {
    const key = 'devtools-status-repeat-a';
    const doc = newDoc(key);
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();

    captured.length = 0;
    // NOTE(hackerwins): The sync loop republishes `Synced` on every round it
    // runs, which is every 50ms while a document has changes to push.
    const syncStatus = (value: DocSyncStatus) =>
      doc.publish([{ type: DocEventType.SyncStatusChanged, value }]);
    syncStatus(DocSyncStatus.Synced);
    syncStatus(DocSyncStatus.Synced);
    syncStatus(DocSyncStatus.Synced);
    syncStatus(DocSyncStatus.SyncFailed);
    syncStatus(DocSyncStatus.Synced);
    await flush();

    const values = notificationsOf('doc::notification::partial', key).map(
      (m) => m.notification.event.value,
    );
    expect(values).toEqual([
      DocSyncStatus.Synced,
      DocSyncStatus.SyncFailed,
      DocSyncStatus.Synced,
    ]);
  });

  it('collapses a retry loop but never a data-loss record', async () => {
    const key = 'devtools-retry-a';
    const doc = newDoc(key);
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();

    captured.length = 0;
    // NOTE(hackerwins): A document holding an invalid token publishes this
    // from the sync loop every retrySyncLoopDelay and again from the watch
    // loop every reconnectStreamDelay, both 1s by default.
    for (let i = 0; i < 50; i++) {
      doc.publish([
        {
          type: DocEventType.AuthError,
          value: { reason: 'unauthenticated', method: 'PushPull' },
        },
      ]);
    }
    // Two genuine data-loss events must both survive that flood.
    doc.publish([
      {
        type: DocEventType.LocalChangesDropped,
        value: { reason: 'epoch-reanchor', changes: [] },
      },
    ]);
    doc.publish([
      {
        type: DocEventType.LocalChangesDropped,
        value: { reason: 'epoch-reanchor', changes: [] },
      },
    ]);
    await flush();

    const types = notificationsOf('doc::notification::partial', key).map(
      (m) => m.notification.event.type,
    );
    expect(types).toEqual([
      DocEventType.AuthError,
      DocEventType.LocalChangesDropped,
      DocEventType.LocalChangesDropped,
    ]);

    // A different reason is a different condition, so it is recorded.
    captured.length = 0;
    doc.publish([
      {
        type: DocEventType.AuthError,
        value: { reason: 'token expired', method: 'PushPull' },
      },
    ]);
    await flush();
    expect(
      notificationsOf('doc::notification::partial', key).map(
        (m) => m.notification.event.type,
      ),
    ).toEqual([DocEventType.AuthError]);
  });

  it('restarts a recording past its limit from a baseline', async () => {
    const key = 'devtools-limit-a';
    setRecordingLimits({ batches: 3 });
    const doc = new yorkie.Document<{ items?: Array<number>; n?: number }>(
      key,
      { enableDevtools: true },
    );
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();

    // `replay` rebuilds a document the way the panel does: from an empty one.
    const replay = (events: Array<DocEventsForReplay>) => {
      const replayed = new yorkie.Document(key);
      for (const batch of events) {
        replayed.applyDocEventsForReplay(batch);
      }
      return replayed.toSortedJSON();
    };

    captured.length = 0;
    doc.update((root) => {
      root.items = [1];
    });
    doc.update((root) => {
      root.items!.push(2);
    });
    doc.update((root) => {
      root.n = 1;
    });
    await flush();
    expect(notificationsOf('doc::sync::partial', key)).toHaveLength(3);
    expect(notificationsOf('doc::sync::full', key)).toEqual([]);

    // The fourth batch would exceed the limit: the panel gets the restarted
    // recording, a single baseline that already contains this batch.
    captured.length = 0;
    doc.update((root) => {
      root.items!.push(3);
    });
    await flush();
    expect(notificationsOf('doc::sync::partial', key)).toEqual([]);
    const full = notificationsOf('doc::sync::full', key);
    expect(full).toHaveLength(1);
    expect(full[0].events).toHaveLength(1);
    expect(full[0].events[0][0].type).toBe(DocEventType.Snapshot);
    expect(replay(full[0].events)).toBe(doc.toSortedJSON());

    // Recording goes on from the baseline.
    captured.length = 0;
    doc.update((root) => {
      root.n = 2;
    });
    await flush();
    expect(notificationsOf('doc::sync::partial', key)).toHaveLength(1);
    const recording = window.docEventsForReplayByDocKey.get(key)!;
    expect(recording).toHaveLength(2);
    expect(replay(recording)).toBe(doc.toSortedJSON());
    expect(doc.toSortedJSON()).toBe('{"items":[1,2,3],"n":2}');
  });

  it('sends the checkpoint after a full sync and when it moves', async () => {
    const key = 'devtools-checkpoint-a';
    const doc = newDoc(key);
    postFromPanel({ msg: 'devtools::connect' });
    await flush();

    captured.length = 0;
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();
    // The checkpoint follows the lists it indexes.
    const order = captured
      .filter((m) => 'docKey' in m && m.docKey === key)
      .map((m) => m.msg);
    expect(order).toEqual([
      'doc::sync::full',
      'doc::notification::full',
      'doc::checkpoint',
    ]);
    expect(notificationsOf('doc::checkpoint', key)[0]).toMatchObject({
      clientSeq: 0,
      serverSeq: '0',
      since: 0,
    });

    doc.update((root) => {
      root.key = 'a1';
    });
    doc.update((root) => {
      root.key = 'a2';
    });
    captured.length = 0;
    doc.acknowledgePushedChanges(doc.createChangePack());
    await flush();
    const [checkpoint] = notificationsOf('doc::checkpoint', key);
    expect(checkpoint).toMatchObject({ clientSeq: 2, serverSeq: '0' });
    // A bigint would not survive the relay's JSON port.
    expect(typeof checkpoint.serverSeq).toBe('string');
    expect(JSON.parse(JSON.stringify(checkpoint))).toEqual(checkpoint);
  });

  it('skips a checkpoint that has not moved until the next full sync', async () => {
    const key = 'devtools-checkpoint-repeat';
    const doc = newDoc(key);
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();
    expect(notificationsOf('doc::checkpoint', key)).toHaveLength(1);

    // A pushpull that moves nothing reports the same checkpoint again.
    captured.length = 0;
    doc.acknowledgePushedChanges(doc.createChangePack());
    doc.acknowledgePushedChanges(doc.createChangePack());
    await flush();
    expect(notificationsOf('doc::checkpoint', key)).toEqual([]);

    doc.update((root) => {
      root.key = 'a1';
    });
    doc.acknowledgePushedChanges(doc.createChangePack());
    doc.acknowledgePushedChanges(doc.createChangePack());
    await flush();
    expect(notificationsOf('doc::checkpoint', key)).toEqual([
      expect.objectContaining({ clientSeq: 1, since: 0 }),
    ]);

    // A re-subscribe replaces the panel's lists, so the same checkpoint goes
    // out again after them.
    captured.length = 0;
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();
    expect(notificationsOf('doc::checkpoint', key)).toEqual([
      expect.objectContaining({ clientSeq: 1, since: 0 }),
    ]);
  });

  it('marks the recording before a re-anchor as not comparable', async () => {
    const key = 'devtools-checkpoint-reanchor';
    const doc = newDoc(key);
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();

    doc.update((root) => {
      root.key = 'a1';
    });
    doc.update((root) => {
      root.key = 'a2';
    });
    await flush();
    const recorded = window.docEventsForReplayByDocKey.get(key)!.length;
    expect(recorded).toBe(2);

    captured.length = 0;
    doc.resetForReanchor();
    await flush();
    expect(notificationsOf('doc::checkpoint', key)).toEqual([
      expect.objectContaining({ clientSeq: 0, since: recorded }),
    ]);

    // A re-subscribe hands over the same recording, so `since` stays.
    captured.length = 0;
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();
    expect(notificationsOf('doc::checkpoint', key)).toEqual([
      expect.objectContaining({ since: recorded }),
    ]);
  });

  it('resets the comparable range when the recording restarts', async () => {
    const key = 'devtools-checkpoint-restart';
    setRecordingLimits({ batches: 2 });
    const doc = new yorkie.Document<{ n?: number }>(key, {
      enableDevtools: true,
    });
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();
    doc.update((root) => {
      root.n = 1;
    });
    doc.resetForReanchor();
    await flush();
    expect(notificationsOf('doc::checkpoint', key).at(-1)?.since).toBe(1);

    captured.length = 0;
    doc.update((root) => {
      root.n = 2;
    });
    doc.update((root) => {
      root.n = 3;
    });
    await flush();
    expect(notificationsOf('doc::sync::full', key)).toHaveLength(1);
    expect(notificationsOf('doc::checkpoint', key).at(-1)?.since).toBe(0);
  });

  it('sends no checkpoint for a document without devtools', async () => {
    const key = 'devtools-checkpoint-off';
    const doc = new yorkie.Document<TestDoc>(key);
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();
    doc.update((root) => {
      root.key = 'a1';
    });
    doc.acknowledgePushedChanges(doc.createChangePack());
    doc.resetForReanchor();
    await flush();
    expect(keysOf('doc::checkpoint', [key])).toEqual([]);
  });

  it('restarts the recording quietly while no panel is synced', async () => {
    const key = 'devtools-limit-quiet-a';
    setRecordingLimits({ batches: 2 });
    const doc = newDoc(key);
    for (let i = 0; i < 5; i++) {
      doc.update((root) => {
        root.key = `v${i}`;
      });
    }
    await flush();
    expect(notificationsOf('doc::sync::full', key)).toEqual([]);

    // The recording stays bounded and still replays to the live root. The
    // third and fifth updates restart it; the fourth follows the baseline.
    const recording = window.docEventsForReplayByDocKey.get(key)!;
    expect(recording).toHaveLength(1);
    expect(recording[0][0].type).toBe(DocEventType.Snapshot);
    const replayed = new yorkie.Document(key);
    for (const batch of recording) {
      replayed.applyDocEventsForReplay(batch);
    }
    expect(replayed.toSortedJSON()).toBe(doc.toSortedJSON());
  });

  it('keeps the actor and online peers across a restart', async () => {
    const key = 'devtools-limit-presence-a';
    const self = 'aaaaaaaaaaaaaaaaaaaaaaaa';
    const peer = 'bbbbbbbbbbbbbbbbbbbbbbbb';
    setRecordingLimits({ batches: 2 });
    const doc = new yorkie.Document<{ n?: number }, { name: string }>(key, {
      enableDevtools: true,
    });
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();

    // Attach the way `Client.attach` does, then let one peer come online
    // with a presence the way the watch stream's init does.
    doc.setActor(self);
    doc.applyStatus(DocStatus.Attached);
    doc.update((_, p) => p.set({ name: 'self' }));
    (doc as any).presences.set(peer, { name: 'peer' });
    doc.applyWatchInit([self, peer]);
    expect(doc.getOthersForTest()).toEqual([
      { clientID: peer, presence: { name: 'peer' } },
    ]);

    // Edit past the limit, so the recording no longer holds the attach.
    captured.length = 0;
    for (let i = 0; i < 3; i++) {
      doc.update((root) => {
        root.n = i;
      });
    }
    await flush();
    const full = notificationsOf('doc::sync::full', key);
    expect(full.length).toBeGreaterThan(0);
    const { events } = full[full.length - 1];
    expect(events).toEqual(window.docEventsForReplayByDocKey.get(key));
    expect(events[0][0].type).toBe(DocEventType.Snapshot);

    const replayed = new yorkie.Document(key);
    for (const batch of events) {
      replayed.applyDocEventsForReplay(batch);
    }
    expect(replayed.toSortedJSON()).toBe(doc.toSortedJSON());
    expect(replayed.getSelfForTest()).toEqual(doc.getSelfForTest());
    expect(replayed.getSelfForTest()).toEqual({
      clientID: self,
      presence: { name: 'self' },
    });
    expect(replayed.getOthersForTest()).toEqual(doc.getOthersForTest());
  });

  // `Client.attach` gives the queue its actor, and with it the slot a queued
  // move made its identity. What follows names the slot by the new one, which
  // a replay of the changes as they were recorded would not hold.
  it('replays an edit on an element moved before the attach', async () => {
    const key = 'devtools-restamp-move';
    const doc = new yorkie.Document<{ arr: JSONArray<number> }>(key, {
      enableDevtools: true,
    });
    const idAt = (i: number) =>
      doc.getRoot().arr.getElementByIndex!(i).getID!();
    doc.update((root) => {
      root.arr = [1, 2, 3] as unknown as JSONArray<number>;
    });
    doc.update((root) => root.arr.moveFront!(idAt(2)));
    doc.setActor('aaaaaaaaaaaaaaaaaaaaaaaa');
    doc.update((root) => root.arr.insertAfter!(idAt(0), 4));
    await flush();
    expect(doc.toSortedJSON()).toBe('{"arr":[3,4,1,2]}');

    const replayed = new yorkie.Document(key);
    for (const batch of window.docEventsForReplayByDocKey.get(key)!) {
      replayed.applyDocEventsForReplay(batch);
    }
    expect(replayed.toSortedJSON()).toBe(doc.toSortedJSON());
  });

  it('keeps only the most recent notifications', async () => {
    const key = 'devtools-notification-limit-a';
    setRecordingLimits({ notifications: 3 });
    const doc = newDoc(key);
    postFromPanel({ msg: 'devtools::connect' });
    await flush();

    for (let i = 0; i < 5; i++) {
      doc.publish([
        {
          type: DocEventType.AuthError,
          value: { reason: `reason ${i}`, method: 'PushPull' },
        },
      ]);
    }
    await flush();

    captured.length = 0;
    postFromPanel({ msg: 'devtools::subscribe', docKey: key });
    await flush();

    const full = notificationsOf('doc::notification::full', key);
    expect(full).toHaveLength(1);
    expect(
      full[0].notifications.map(
        (n) => (n.event.value as { reason: string }).reason,
      ),
    ).toEqual(['reason 2', 'reason 3', 'reason 4']);
  });

  it('announces the SDK version on doc::available', async () => {
    const key = 'devtools-sdk-version-a';
    const doc = newDoc(key);
    postFromPanel({ msg: 'devtools::connect' });
    await flush();
    doc.applyStatus(DocStatus.Attached);
    await flush();

    const announced = notificationsOf('doc::available', key);
    // Once on connect, once on attach.
    expect(announced).toHaveLength(2);
    for (const message of announced) {
      expect(message.sdkVersion).toBe(pkg.version);
    }
  });

  it('asks the panel to refresh when no panel is connected', async () => {
    const key = 'devtools-refresh-a';
    captured.length = 0;
    newDoc(key);
    await flush();

    expect(captured.some((m) => m.msg === 'refresh-devtools')).toBe(true);
    expect(keysOf('doc::available', [key])).toEqual([]);
  });
});

describe('Devtools event classification', () => {
  // NOTE(hackerwins): The two sets are written out here rather than derived
  // from the guards, so that a `DocEventType` added to `document.ts` fails this
  // test until someone decides whether devtools replays it or reports it.
  const replayableTypes = new Set<string>([
    DocEventType.StatusChanged,
    DocEventType.Snapshot,
    DocEventType.LocalChange,
    DocEventType.RemoteChange,
    DocEventType.Initialized,
    DocEventType.Watched,
    DocEventType.Unwatched,
    DocEventType.PresenceChanged,
  ]);
  const notificationTypes = new Set<string>([
    DocEventType.ConnectionChanged,
    DocEventType.SyncStatusChanged,
    DocEventType.AuthError,
    DocEventType.EpochMismatch,
    DocEventType.WriteRejected,
    DocEventType.LocalChangesDropped,
    DocEventType.PersistDisabled,
  ]);

  it('classifies every document event type exactly once', () => {
    for (const type of Object.values(DocEventType)) {
      const replayable = replayableTypes.has(type);
      const notification = notificationTypes.has(type);

      expect(
        replayable || notification,
        `'${type}' is unclassified: devtools would drop it. Add it to the ` +
          'replay union or to the notification union, and to the matching ' +
          'set in this test.',
      ).toBe(true);
      expect(replayable && notification).toBe(false);

      const event = { type } as DocEvent;
      expect(isDocEventForReplay(event)).toBe(replayable);
      expect(isDocNotificationEvent(event)).toBe(notification);
    }
  });
});
