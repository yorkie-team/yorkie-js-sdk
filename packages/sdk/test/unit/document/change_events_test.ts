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

import { describe, it, assert, expect } from 'vitest';

import {
  Document,
  DocStatus,
  ReissueToken,
} from '@yorkie-js/sdk/src/document/document';
import { Change } from '@yorkie-js/sdk/src/document/change/change';
import { ChangePack } from '@yorkie-js/sdk/src/document/change/change_pack';
import { Checkpoint } from '@yorkie-js/sdk/src/document/change/checkpoint';
import { InitialVersionVector } from '@yorkie-js/sdk/src/document/time/version_vector';
import {
  ChangeEventInput,
  ChangeEventsCapability,
} from '@yorkie-js/sdk/src/document/change/change_event';
import { PresencePatchCapability } from '@yorkie-js/sdk/src/document/presence/change';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';
import { Json } from '@yorkie-js/sdk/src/document/document';

type Root = { k?: string; n?: number };

function createDoc(): Document<Root> {
  return new Document<Root>('change-events-test');
}

/**
 * `ack` hands the document a server pack that acknowledges everything pushed
 * so far and advertises the given capabilities.
 */
function ack(doc: Document<Root>, capabilities: Array<string>): void {
  const pack = doc.createChangePack();
  const changes = pack.getChanges();
  const lastSeq = changes.length
    ? changes[changes.length - 1].getID().getClientSeq()
    : 0;
  doc.applyChangePack(
    ChangePack.create(
      pack.getDocumentKey(),
      Checkpoint.of(0n, lastSeq),
      false,
      [],
      InitialVersionVector,
      undefined,
      0n,
      capabilities,
    ),
  );
}

/**
 * `attachedDoc` returns a document attached to a server that advertises the
 * given capabilities.
 */
function attachedDoc(
  capabilities: Array<string> = [ChangeEventsCapability],
): Document<Root> {
  const doc = createDoc();
  ack(doc, capabilities);
  doc.applyStatus(DocStatus.Attached);
  return doc;
}

const mention: ChangeEventInput = {
  type: 'comment.mention',
  payload: { threadId: 't1', recipientUserIds: ['u2'] },
};

function expectCode(fn: () => void, code: Code): void {
  try {
    fn();
  } catch (err) {
    assert.instanceOf(err, YorkieError);
    assert.equal((err as YorkieError).code, code);
    return;
  }
  assert.fail(`expected ${code}`);
}

function pendingChanges(doc: Document<Root>): Array<Change<any>> {
  return doc.createChangePack().getChanges();
}

describe('Change events', function () {
  it('keeps a string second argument as the message', function () {
    const doc = createDoc();
    doc.update((root) => {
      root.k = 'v';
    }, 'set k');

    const [change] = pendingChanges(doc);
    assert.equal(change.getMessage(), 'set k');
    assert.deepEqual(change.getEvents(), []);
    assert.equal(
      converter.toChangePack(doc.createChangePack()).changes[0].events.length,
      0,
    );
  });

  it('takes a message and events from an options object', function () {
    const doc = attachedDoc();
    assert.isTrue(doc.supportsChangeEvents());

    doc.update(
      (root) => {
        root.k = 'v';
      },
      { message: 'mention', events: [mention] },
    );

    const [change] = pendingChanges(doc);
    assert.equal(change.getMessage(), 'mention');
    assert.deepEqual(change.getEvents(), [
      {
        type: 'comment.mention',
        payload: '{"threadId":"t1","recipientUserIds":["u2"]}',
      },
    ]);
    assert.equal(doc.getRoot().k, 'v');
  });

  it('treats an options object without events as a plain update', function () {
    const doc = createDoc();
    doc.update(
      (root) => {
        root.k = 'v';
      },
      { message: 'only a message' },
    );
    doc.update(
      (root) => {
        root.n = 1;
      },
      { events: [] },
    );

    const changes = pendingChanges(doc);
    assert.equal(changes[0].getMessage(), 'only a message');
    assert.deepEqual(
      changes.map((c) => c.getEvents()),
      [[], []],
    );
  });

  describe('validation', function () {
    const cases: Array<[string, unknown]> = [
      [
        'more than 10 events',
        Array.from({ length: 11 }, () => ({ type: 'a', payload: 1 })),
      ],
      ['events that are not an array', { type: 'a', payload: 1 }],
      ['an event that is not an object', ['comment.mention']],
      ['a null event', [null]],
      // eslint-disable-next-line no-sparse-arrays
      ['a sparse array of events', [, { type: 'a', payload: 1 }]],
      ['an empty type', [{ type: '', payload: 1 }]],
      ['a type longer than 64', [{ type: 'a'.repeat(65), payload: 1 }]],
      ['an uppercase type', [{ type: 'Comment.mention', payload: 1 }]],
      ['a type starting with a dot', [{ type: '.mention', payload: 1 }]],
      ['a type with a space', [{ type: 'comment mention', payload: 1 }]],
      ['a type that is not a string', [{ type: 1, payload: 1 }]],
      ['a missing payload', [{ type: 'a' }]],
      ['a function payload', [{ type: 'a', payload: () => 1 }]],
      ['a BigInt payload', [{ type: 'a', payload: 1n }]],
      ['a payload over 4096 bytes', [{ type: 'a', payload: 'x'.repeat(4095) }]],
      [
        'a payload over 4096 bytes in UTF-8',
        // 1366 three-byte characters plus the quotes are 4100 bytes, though
        // only 1368 UTF-16 code units.
        [{ type: 'a', payload: '가'.repeat(1366) }],
      ],
    ];

    for (const [name, events] of cases) {
      it(`rejects ${name} before running the updater`, function () {
        const doc = attachedDoc();
        let ran = false;
        expectCode(
          () =>
            doc.update(
              (root) => {
                ran = true;
                root.k = 'v';
              },
              { events: events as Array<ChangeEventInput> },
            ),
          Code.ErrInvalidArgument,
        );
        assert.isFalse(ran);
        assert.equal(pendingChanges(doc).length, 0);
        assert.isUndefined(doc.getRoot().k);
      });
    }

    it('accepts the limits exactly', function () {
      const doc = attachedDoc();
      const empty: Record<string, Json> = {};
      const events: Array<ChangeEventInput> = Array.from(
        { length: 10 },
        (_, i) => ({ type: `a${i}._-`, payload: i }),
      );
      // A string of 4094 characters serializes to exactly 4096 bytes.
      events[0] = { type: 'a'.repeat(64), payload: 'x'.repeat(4094) };
      events[1] = { type: '0', payload: null };
      events[2] = { type: 'b', payload: empty };
      doc.update(
        (root) => {
          root.k = 'v';
        },
        { events },
      );

      const [change] = pendingChanges(doc);
      assert.equal(change.getEvents().length, 10);
      assert.equal(change.getEvents()[0].payload.length, 4096);
      assert.equal(change.getEvents()[1].payload, 'null');
      assert.equal(change.getEvents()[2].payload, '{}');
    });

    it('rejects a cyclic payload', function () {
      const doc = attachedDoc();
      const cyclic: Record<string, any> = {};
      cyclic.self = cyclic;
      expectCode(
        () =>
          doc.update(
            (root) => {
              root.k = 'v';
            },
            { events: [{ type: 'a', payload: cyclic }] },
          ),
        Code.ErrInvalidArgument,
      );
      assert.equal(pendingChanges(doc).length, 0);
    });

    it('rejects events when the updater records no change', function () {
      const doc = attachedDoc();
      expectCode(
        () => doc.update(() => {}, { events: [mention] }),
        Code.ErrInvalidArgument,
      );
      assert.equal(pendingChanges(doc).length, 0);
    });
  });

  it('takes null as no options', function () {
    const doc = createDoc();
    doc.update(
      (root) => {
        root.k = 'v';
      },
      null as unknown as string,
    );
    assert.equal(doc.getRoot().k, 'v');
    assert.isUndefined(pendingChanges(doc)[0].getMessage());
  });

  describe('capability', function () {
    it('throws ErrNotAttached while the capability is unknown', function () {
      const doc = createDoc();
      assert.isFalse(doc.supportsChangeEvents());
      let ran = false;
      expectCode(
        () =>
          doc.update(
            (root) => {
              ran = true;
              root.k = 'v';
            },
            { events: [mention] },
          ),
        Code.ErrNotAttached,
      );
      assert.isFalse(ran);
      assert.equal(pendingChanges(doc).length, 0);
      assert.isUndefined(doc.getRoot().k);
    });

    it('throws ErrUnimplemented when the server lacks the capability', function () {
      const doc = attachedDoc([PresencePatchCapability]);
      assert.isFalse(doc.supportsChangeEvents());
      let ran = false;
      expectCode(
        () =>
          doc.update(
            (root) => {
              ran = true;
              root.k = 'v';
            },
            { events: [mention] },
          ),
        Code.ErrUnimplemented,
      );
      assert.isFalse(ran);
      assert.equal(pendingChanges(doc).length, 0);
      assert.isUndefined(doc.getRoot().k);
    });

    it('follows the latest pack the server returned', function () {
      const doc = attachedDoc();
      assert.isTrue(doc.supportsChangeEvents());

      // A reply from a server without the capability (a rolling downgrade)
      // turns it off.
      ack(doc, []);
      assert.isFalse(doc.supportsChangeEvents());

      ack(doc, [ChangeEventsCapability]);
      assert.isTrue(doc.supportsChangeEvents());

      doc.applyStatus(DocStatus.Detached);
      assert.isFalse(doc.supportsChangeEvents());
    });

    it("shows a pack's capability to subscribers notified while applying it", function () {
      const doc = attachedDoc([]);
      const peer = new Document<Root>('change-events-test');
      peer.setActor('0123456789abcdef01234567');
      peer.update((root) => {
        root.k = 'v';
      });
      const remote = peer.createChangePack().getChanges();

      let seen: boolean | undefined;
      const unsubscribe = doc.subscribe((event) => {
        if (event.type === 'remote-change') {
          seen = doc.supportsChangeEvents();
        }
      });
      doc.applyChangePack(
        ChangePack.create(
          doc.getKey(),
          Checkpoint.of(1n, 0),
          false,
          remote,
          InitialVersionVector,
          undefined,
          0n,
          [ChangeEventsCapability],
        ),
      );
      unsubscribe();
      assert.isTrue(seen);
    });

    it('learns the capability from an acknowledged push too', function () {
      const doc = attachedDoc([]);
      assert.isFalse(doc.supportsChangeEvents());

      const ackPack = (capabilities: Array<string>) =>
        ChangePack.create<any>(
          doc.getKey(),
          Checkpoint.of(0n, 0),
          false,
          [],
          InitialVersionVector,
          undefined,
          0n,
          capabilities,
        );
      doc.acknowledgePushedChanges(ackPack([ChangeEventsCapability]));
      assert.isTrue(doc.supportsChangeEvents());
      doc.acknowledgePushedChanges(ackPack([]));
      assert.isFalse(doc.supportsChangeEvents());
    });

    it('forgets the capability on an in-place restore', function () {
      const doc = attachedDoc();
      doc.restoreFromBytes(doc.toBytes());
      assert.equal(doc.getStatus(), DocStatus.Attached);
      assert.isFalse(doc.supportsChangeEvents());
    });

    it('forgets the capability when appended changes are restored', function () {
      const source = createDoc();
      source.update((root) => {
        root.k = 'v';
      });
      const doc = attachedDoc();
      doc.restoreAppendedChanges(source.getPendingChangeStructs());
      assert.equal(doc.getStatus(), DocStatus.Attached);
      assert.isFalse(doc.supportsChangeEvents());
    });

    it('forgets the capability on a re-anchor', function () {
      const doc = attachedDoc();
      doc.resetForReanchor();
      assert.equal(doc.getStatus(), DocStatus.Attached);
      assert.isFalse(doc.supportsChangeEvents());
    });

    it('needs no capability for an update without events', function () {
      const doc = createDoc();
      doc.update(
        (root) => {
          root.k = 'v';
        },
        { message: 'm', events: [] },
      );
      assert.equal(doc.getRoot().k, 'v');
    });
  });

  it('encodes events on push and leaves them out on pull', function () {
    const doc = attachedDoc();
    doc.update(
      (root) => {
        root.k = 'v';
      },
      {
        message: 'm',
        events: [mention, { type: 'thread.resolved', payload: 'x' }],
      },
    );

    const pbPack = converter.toChangePack(doc.createChangePack());
    assert.deepEqual(
      pbPack.changes[0].events.map(({ type, payload }) => ({ type, payload })),
      [
        {
          type: 'comment.mention',
          payload: '{"threadId":"t1","recipientUserIds":["u2"]}',
        },
        { type: 'thread.resolved', payload: '"x"' },
      ],
    );

    // A pulled change never exposes events, even if a server sent some.
    const decoded = converter.fromChangePack<any>(pbPack);
    assert.equal(decoded.getChanges()[0].getMessage(), 'm');
    assert.deepEqual(decoded.getChanges()[0].getEvents(), []);
  });

  it('keeps events on a pending change across offline persistence', function () {
    const doc = attachedDoc();
    doc.update(
      (root) => {
        root.k = 'v';
      },
      { events: [mention] },
    );
    const events = pendingChanges(doc)[0].getEvents();

    // The per-change log path.
    const [struct] = doc.getPendingChangeStructs();
    assert.deepEqual(Change.fromStruct(struct).getEvents(), events);

    // The whole-document envelope path.
    const restored = Document.fromBytes<Root>(doc.getKey(), doc.toBytes());
    const [change] = pendingChanges(restored);
    assert.deepEqual(change.getEvents(), events);
    assert.deepEqual(
      converter
        .toChangePack(restored.createChangePack())
        .changes[0].events.map(({ type, payload }) => ({ type, payload })),
      events,
    );
    // The capability is not persisted: it is learned again on attach.
    assert.isFalse(restored.supportsChangeEvents());
  });

  it('keeps events when a never-synced document re-issues its actor', function () {
    // A never-synced document is detached, but events need an attached one
    // with the capability, so reach in for both.
    const doc = createDoc();
    const internals = doc as unknown as {
      status: DocStatus;
      changeEventsSupported: boolean;
    };
    internals.status = DocStatus.Attached;
    internals.changeEventsSupported = true;
    doc.update(
      (root) => {
        root.k = 'v';
      },
      { events: [mention] },
    );
    internals.status = DocStatus.Detached;
    const events = pendingChanges(doc)[0].getEvents();
    assert.lengthOf(events, 1);

    const actor = '000000000000000000000001';
    assert.isTrue(doc.setActor(actor, { reissue: ReissueToken }));
    const [change] = pendingChanges(doc);
    assert.equal(change.getID().getActorID(), actor);
    assert.deepEqual(change.getEvents(), events);
  });

  it('does not re-emit events on undo or redo', function () {
    const doc = attachedDoc();
    doc.update(
      (root) => {
        root.k = 'v';
      },
      { events: [mention] },
    );
    doc.history.undo();
    doc.history.redo();

    const changes = pendingChanges(doc);
    assert.equal(changes.length, 3);
    assert.equal(changes[0].getEvents().length, 1);
    assert.deepEqual(changes[1].getEvents(), []);
    assert.deepEqual(changes[2].getEvents(), []);
    assert.isTrue(changes[1].isUndoRedo());
    expect(
      converter
        .toChangePack(doc.createChangePack())
        .changes.map((c) => c.events.length),
    ).toEqual([1, 0, 0]);
  });
});
