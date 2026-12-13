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
import type { Devtools } from '@yorkie-js/sdk';
import {
  describeNotification,
  formatBytes,
  groupNotifications,
  summarizeHealth,
  takeNewErrors,
} from '../src/devtools/notifications';

const n = (
  type: string,
  value?: unknown,
  timestamp = 1,
): Devtools.DocNotification =>
  ({ event: { type, value }, timestamp }) as Devtools.DocNotification;

describe('describeNotification', () => {
  it('reads a connected stream as info', () => {
    const info = describeNotification(n('connection-changed', 'connected'));
    expect(info).toEqual({
      label: 'Connection changed',
      severity: 'info',
      summary: 'The watch stream connected.',
    });
  });

  it('reads a disconnected stream as a warning with a next step', () => {
    const info = describeNotification(n('connection-changed', 'disconnected'));
    expect(info.severity).toBe('warn');
    expect(info.summary).toMatch(/disconnected/);
    expect(info.nextStep).toMatch(/network/);
  });

  it('reads sync statuses', () => {
    expect(describeNotification(n('sync-status-changed', 'synced'))).toEqual({
      label: 'Sync status',
      severity: 'info',
      summary: 'The document synced with the server.',
    });
    const failed = describeNotification(
      n('sync-status-changed', 'sync-failed'),
    );
    expect(failed.severity).toBe('warn');
    expect(failed.summary).toBe('Syncing with the server failed.');
  });

  it('reads an auth error with its method and reason', () => {
    const info = describeNotification(
      n('auth-error', { method: 'Watch', reason: 'token expired' }),
    );
    expect(info.label).toBe('Auth error');
    expect(info.severity).toBe('warn');
    expect(info.summary).toBe(
      'The server refused the watch stream request: token expired.',
    );
    expect(info.nextStep).toMatch(/authTokenInjector/);
  });

  it('reads an epoch mismatch as a warning', () => {
    const info = describeNotification(
      n('epoch-mismatch', { method: 'PushPull' }),
    );
    expect(info.label).toBe('Epoch mismatch');
    expect(info.severity).toBe('warn');
    expect(info.nextStep).toBe('Detach and reattach the document to recover.');
  });

  it('reads a rejected write as an error with a next step per code', () => {
    const size = describeNotification(
      n('write-rejected', {
        code: 'ErrDocumentSizeExceedsLimit',
        reason: 'document size exceeds limit',
        method: 'PushPull',
      }),
    );
    expect(size.label).toBe('Write rejected');
    expect(size.severity).toBe('error');
    expect(size.summary).toContain(
      '(ErrDocumentSizeExceedsLimit: document size exceeds limit)',
    );
    expect(size.nextStep).toMatch(
      /^The document is over the project's size limit\./,
    );

    expect(
      describeNotification(n('write-rejected', { code: 'ErrChangeTooLarge' }))
        .nextStep,
    ).toMatch(/smaller changes/);
    expect(
      describeNotification(n('write-rejected', { code: 'ErrPermissionDenied' }))
        .nextStep,
    ).toBe("Check the client's write permission for this document.");
    expect(
      describeNotification(n('write-rejected', { code: 'ErrSomethingNew' }))
        .nextStep,
    ).toMatch(/Resending will not help/);
  });

  it('reads dropped local changes as data loss with the count', () => {
    const info = describeNotification(
      n('local-changes-dropped', {
        reason: 'epoch-reanchor',
        changes: [{}, {}],
      }),
    );
    expect(info.label).toBe('Local changes dropped');
    expect(info.severity).toBe('error');
    expect(info.summary).toMatch(/^2 local changes were discarded because/);
    expect(info.summary).toMatch(/never reached the server/);
    expect(info.nextStep).toMatch(/re-apply them/);

    const one = describeNotification(
      n('local-changes-dropped', { reason: 'write-denied', changes: [{}] }),
    );
    expect(one.summary).toMatch(
      /^1 local change was discarded because the server refused/,
    );
    expect(one.nextStep).toMatch(/re-apply it/);

    const unknown = describeNotification(
      n('local-changes-dropped', { reason: 'future-reason' }),
    );
    expect(unknown.summary).toBe(
      'Local changes were discarded because future-reason. They never reached the server.',
    );
  });

  it('reads disabled persistence as a warning with its cost', () => {
    const large = describeNotification(
      n('persist-disabled', { reason: 'too-large', bytes: 3 * 1024 * 1024 }),
    );
    expect(large.label).toBe('Persistence disabled');
    expect(large.severity).toBe('warn');
    expect(large.summary).toContain(
      'it is 3.0 MB, larger than maxPersistBytes',
    );
    const slow = describeNotification(
      n('persist-disabled', { reason: 'too-slow', millis: 152.4 }),
    );
    expect(slow.summary).toContain('writing it took 152 ms');
  });

  it('names an unknown event type', () => {
    const info = describeNotification(n('future-event'));
    expect(info.label).toBe('Unknown event (future-event)');
    expect(info.severity).toBe('info');
  });

  it('shortens a long reason from the payload', () => {
    const info = describeNotification(
      n('auth-error', { method: 'PushPull', reason: 'x'.repeat(1000) }),
    );
    expect(info.summary.length).toBeLessThan(260);
  });

  it('never throws on a garbled payload', () => {
    const garbled: Array<unknown> = [
      undefined,
      null,
      0,
      'connection-changed',
      [],
      {},
      { event: null },
      { event: 'write-rejected' },
      { event: { type: 42 } },
      { event: { type: {} } },
    ];
    const values: Array<unknown> = [
      undefined,
      null,
      42,
      'x',
      [],
      { code: {}, reason: 7, method: null },
      { changes: 'many', reason: {} },
      { changes: null },
      { bytes: 'big', millis: Number.NaN, reason: 'too-large' },
      { bytes: -1, reason: 'too-slow', millis: Infinity },
    ];
    const types = [
      'connection-changed',
      'sync-status-changed',
      'auth-error',
      'epoch-mismatch',
      'write-rejected',
      'local-changes-dropped',
      'persist-disabled',
      'unknown',
    ];
    const all = [
      ...garbled,
      ...types.flatMap((type) => values.map((value) => n(type, value))),
    ];
    for (const value of all) {
      const info = describeNotification(value as Devtools.DocNotification);
      expect(typeof info.label).toBe('string');
      expect(typeof info.summary).toBe('string');
      expect(info.summary).not.toMatch(/undefined|\[object Object\]|NaN/);
      if (info.nextStep !== undefined) {
        expect(typeof info.nextStep).toBe('string');
      }
    }
    expect(() =>
      summarizeHealth(all as Array<Devtools.DocNotification>),
    ).not.toThrow();
    expect(() =>
      groupNotifications(all as Array<Devtools.DocNotification>, 'all'),
    ).not.toThrow();
    expect(() =>
      takeNewErrors(all as Array<Devtools.DocNotification>, new Set()),
    ).not.toThrow();
  });
});

describe('formatBytes', () => {
  it('renders bytes, kilobytes and megabytes', () => {
    expect(formatBytes(1)).toBe('1 byte');
    expect(formatBytes(512)).toBe('512 bytes');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(50 * 1024 * 1024)).toBe('50 MB');
  });
});

describe('summarizeHealth', () => {
  it('reports unknown with no notifications', () => {
    expect(summarizeHealth([])).toEqual({
      connection: 'unknown',
      sync: 'unknown',
      errors: 0,
      warnings: 0,
    });
  });

  it('keeps the latest connection and sync state and counts problems', () => {
    const health = summarizeHealth([
      n('connection-changed', 'disconnected'),
      n('write-rejected', { code: 'ErrChangeTooLarge' }),
      n('local-changes-dropped', { reason: 'epoch-reanchor', changes: [] }),
      n('sync-status-changed', 'sync-failed'),
      n('connection-changed', 'connected'),
      n('sync-status-changed', 'synced'),
    ]);
    expect(health).toEqual({
      connection: 'connected',
      sync: 'synced',
      errors: 2,
      warnings: 2,
    });
  });

  it('forgets a synced state after a failed sync', () => {
    const health = summarizeHealth([
      n('sync-status-changed', 'synced'),
      n('sync-status-changed', 'sync-failed'),
    ]);
    expect(health.sync).toBe('unknown');
  });
});

describe('groupNotifications', () => {
  const list = [
    n('connection-changed', 'connected', 1),
    n('write-rejected', { code: 'ErrChangeTooLarge' }, 2),
    n('sync-status-changed', 'synced', 3),
    n('auth-error', { method: 'PushPull' }, 4),
  ];

  it('lists problems newest first, and every row newest first', () => {
    const { attention, all } = groupNotifications(list, 'all');
    expect(attention.map((r) => r.index)).toEqual([3, 1]);
    expect(all.map((r) => r.index)).toEqual([3, 2, 1, 0]);
  });

  it('lists only problems with the problems filter', () => {
    const { attention, all } = groupNotifications(list, 'problems');
    expect(attention).toHaveLength(2);
    expect(all).toHaveLength(0);
  });
});

describe('takeNewErrors', () => {
  it('returns each error once, across list replacements', () => {
    const seen = new Set<string>();
    const first = [
      n('connection-changed', 'connected', 1),
      n('write-rejected', { code: 'ErrChangeTooLarge' }, 2),
    ];
    expect(takeNewErrors(first, seen)).toHaveLength(1);
    // NOTE(hackerwins): A full sync resends the same records as new objects.
    const resent = first.map((x) => ({ ...x, event: { ...x.event } }));
    expect(takeNewErrors(resent, seen)).toHaveLength(0);
    const next = [
      ...resent,
      n('local-changes-dropped', { changes: [] }, 3),
      n('auth-error', { method: 'Watch' }, 4),
    ];
    expect(takeNewErrors(next, seen)).toHaveLength(1);
  });
});
