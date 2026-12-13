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
import { DocEventType, type Devtools } from '@yorkie-js/sdk';
import {
  buildLists,
  deriveSyncStates,
  isCheckpoint,
  localClientSeq,
  syncStateLabel,
  LastSDKWithoutCheckpoint,
  syncStateOf,
  toCheckpoint,
} from '../src/devtools/timeline';

const local = (clientSeq: number): Devtools.DocEventsForReplay =>
  [
    {
      type: DocEventType.LocalChange,
      source: 'local',
      value: { message: '', operations: [], actor: 'a', clientSeq },
    },
  ] as unknown as Devtools.DocEventsForReplay;

const remote = (): Devtools.DocEventsForReplay =>
  [
    {
      type: DocEventType.RemoteChange,
      source: 'remote',
      value: { message: '', operations: [], actor: 'b', clientSeq: 1 },
    },
  ] as unknown as Devtools.DocEventsForReplay;

const presence = (): Devtools.DocEventsForReplay =>
  [
    {
      type: DocEventType.PresenceChanged,
      source: 'local',
      value: { clientID: 'a', presence: {} },
    },
  ] as unknown as Devtools.DocEventsForReplay;

describe('checkpoint shape', () => {
  it('accepts what the SDK sends', () => {
    expect(isCheckpoint({ clientSeq: 3, serverSeq: '12', since: 0 })).toBe(
      true,
    );
    expect(isCheckpoint({ clientSeq: 0, serverSeq: '0' })).toBe(true);
  });

  it('rejects a malformed checkpoint', () => {
    for (const bad of [
      null,
      {},
      { clientSeq: -1, serverSeq: '1' },
      { clientSeq: 1.5, serverSeq: '1' },
      { clientSeq: 1, serverSeq: 1 },
      { clientSeq: 1, serverSeq: '1n' },
      { clientSeq: 1, serverSeq: '1', since: '0' },
    ]) {
      expect(isCheckpoint(bad)).toBe(false);
    }
  });

  it('keeps only the checkpoint fields of a message', () => {
    expect(
      toCheckpoint({
        msg: 'doc::checkpoint',
        docKey: 'k',
        clientSeq: 2,
        serverSeq: '5',
        since: 1,
      }),
    ).toEqual({ clientSeq: 2, serverSeq: '5', since: 1 });
    expect(toCheckpoint({ clientSeq: 'x' })).toBeUndefined();
  });
});

describe('sync state', () => {
  it('reads the highest clientSeq of the local changes in a batch', () => {
    expect(localClientSeq([...local(2), ...local(4)])).toBe(4);
    expect(localClientSeq(presence())).toBeUndefined();
  });

  it('compares a local change with the checkpoint', () => {
    const cp = { clientSeq: 2, serverSeq: '7', since: 0 };
    expect(syncStateOf(local(2), 0, cp)).toBe('pushed');
    expect(syncStateOf(local(3), 1, cp)).toBe('pending');
    expect(syncStateOf(remote(), 2, cp)).toBe('remote');
    expect(syncStateOf(presence(), 3, cp)).toBeUndefined();
  });

  it('says unknown without a checkpoint (an older SDK)', () => {
    expect(syncStateOf(local(1), 0, undefined)).toBe('unknown');
    expect(syncStateOf(remote(), 0, undefined)).toBe('remote');
  });

  it('does not compare changes recorded before a re-anchor', () => {
    // Two changes, a re-anchor at index 2, then the counter starts over.
    const { entries } = buildLists([local(1), local(2), local(1)], false);
    const states = deriveSyncStates(entries, {
      clientSeq: 1,
      serverSeq: '9',
      since: 2,
    });
    expect(entries.map((e) => states.byEvent.get(e.event))).toEqual([
      'reanchored',
      'reanchored',
      'pushed',
    ]);
    expect(states.pending).toBe(0);
  });

  it('counts the pending changes of the whole recording', () => {
    const { entries } = buildLists(
      [local(1), presence(), local(2), remote(), local(3)],
      true,
    );
    const states = deriveSyncStates(entries, { clientSeq: 1, serverSeq: '4' });
    expect(states.pending).toBe(2);
    expect(states.byEvent.size).toBe(4);
  });

  it('names each state', () => {
    const cp = { clientSeq: 1, serverSeq: '12' };
    expect(syncStateLabel('pushed', cp)).toBe('Pushed (as of server seq 12)');
    expect(syncStateLabel('pending', cp)).toBe('Pending');
    expect(syncStateLabel('unknown', undefined)).toBe('Sync state unknown');
  });

  it('blames the SDK only when its version predates the checkpoint', () => {
    expect(syncStateLabel('unknown', undefined, '0.7.31')).toBe(
      'Sync state unknown (SDK too old)',
    );
    expect(syncStateLabel('unknown', undefined, 'v0.6.0')).toBe(
      'Sync state unknown (SDK too old)',
    );
    expect(syncStateLabel('unknown', undefined, '0.7.32-rc.1')).toBe(
      'Sync state unknown (SDK too old)',
    );
    expect(syncStateLabel('unknown', undefined, LastSDKWithoutCheckpoint)).toBe(
      'Sync state unknown (SDK too old)',
    );
    // A current SDK before its first checkpoint, or with nothing attached.
    expect(syncStateLabel('unknown', undefined, '0.7.33')).toBe(
      'Sync state unknown',
    );
    expect(syncStateLabel('unknown', undefined, '0.8.0')).toBe(
      'Sync state unknown',
    );
    // Older SDKs announce no version, and a malformed one proves nothing.
    expect(syncStateLabel('unknown', undefined, undefined)).toBe(
      'Sync state unknown',
    );
    expect(syncStateLabel('unknown', undefined, 'nightly')).toBe(
      'Sync state unknown',
    );
  });
});
