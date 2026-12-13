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
  countProblems,
  describeNotification,
  formatBytes,
  listNotifications,
  notificationKey,
  summarizeHealth,
  errorAnnouncement,
  takeNewErrorEvents,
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

  it('ignores inherited members for page-supplied codes and reasons', () => {
    for (const key of ['__proto__', 'constructor', 'toString']) {
      const rejected = describeNotification(n('write-rejected', { code: key }));
      expect(typeof rejected.nextStep).toBe('string');
      expect(rejected.nextStep).toMatch(/Resending will not help/);
      const dropped = describeNotification(
        n('local-changes-dropped', { reason: key, changes: [{}] }),
      );
      expect(dropped.summary).toBe(
        `1 local change was discarded because ${key}. They never reached the server.`,
      );
    }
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
      countProblems(all as Array<Devtools.DocNotification>),
    ).not.toThrow();
    expect(() =>
      listNotifications(all as Array<Devtools.DocNotification>, 'all'),
    ).not.toThrow();
    expect(() =>
      takeNewErrors('doc', all as Array<Devtools.DocNotification>, new Set()),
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

  it('keeps the latest state and counts only the problems that stand', () => {
    const health = summarizeHealth([
      n('connection-changed', 'disconnected'),
      n('write-rejected', { code: 'ErrChangeTooLarge' }),
      n('local-changes-dropped', { reason: 'epoch-reanchor', changes: [] }),
      n('sync-status-changed', 'sync-failed'),
      n('auth-error', { method: 'PushPull' }),
      n('connection-changed', 'connected'),
      n('sync-status-changed', 'synced'),
    ]);
    expect(health).toEqual({
      connection: 'connected',
      sync: 'synced',
      errors: 2,
      warnings: 1,
    });
  });

  it('stops counting a disconnect once the stream reconnects', () => {
    const blips = [
      n('connection-changed', 'connected', 1),
      n('connection-changed', 'disconnected', 2),
      n('connection-changed', 'connected', 3),
      n('connection-changed', 'disconnected', 4),
      n('connection-changed', 'connected', 5),
    ];
    expect(summarizeHealth(blips)).toMatchObject({
      connection: 'connected',
      warnings: 0,
    });
    const down = [...blips, n('connection-changed', 'disconnected', 6)];
    expect(summarizeHealth(down)).toMatchObject({
      connection: 'disconnected',
      warnings: 1,
    });
  });

  it('reports a failed sync until the next synced', () => {
    const failed = summarizeHealth([
      n('sync-status-changed', 'synced', 1),
      n('sync-status-changed', 'sync-failed', 2),
    ]);
    expect(failed).toMatchObject({ sync: 'failed', warnings: 1 });
    const twice = summarizeHealth([
      n('sync-status-changed', 'sync-failed', 1),
      n('sync-status-changed', 'sync-failed', 2),
    ]);
    expect(twice).toMatchObject({ sync: 'failed', warnings: 2 });
    const recovered = summarizeHealth([
      n('sync-status-changed', 'sync-failed', 1),
      n('sync-status-changed', 'synced', 2),
    ]);
    expect(recovered).toMatchObject({ sync: 'synced', warnings: 0 });
  });
});

describe('countProblems', () => {
  it('keeps resolved problems as history', () => {
    expect(
      countProblems([
        n('connection-changed', 'disconnected', 1),
        n('connection-changed', 'connected', 2),
        n('sync-status-changed', 'sync-failed', 3),
        n('sync-status-changed', 'synced', 4),
        n('write-rejected', { code: 'ErrChangeTooLarge' }, 5),
      ]),
    ).toEqual({ errors: 1, warnings: 2 });
  });
});

describe('listNotifications', () => {
  const list = [
    n('connection-changed', 'connected', 1),
    n('write-rejected', { code: 'ErrChangeTooLarge' }, 2),
    n('sync-status-changed', 'synced', 3),
    n('auth-error', { method: 'PushPull' }, 4),
  ];

  it('lists every row once, newest first, under All', () => {
    const rows = listNotifications(list, 'all');
    expect(rows.map((r) => r.index)).toEqual([3, 2, 1, 0]);
    expect(rows).toHaveLength(list.length);
  });

  it('lists only errors and warnings under Problems', () => {
    const rows = listNotifications(list, 'problems');
    expect(rows.map((r) => r.index)).toEqual([3, 1]);
    expect(rows.map((r) => r.info.severity)).toEqual(['warn', 'error']);
  });
});

describe('takeNewErrors', () => {
  it('returns each error once, across list replacements', () => {
    const seen = new Set<string>();
    const first = [
      n('connection-changed', 'connected', 1),
      n('write-rejected', { code: 'ErrChangeTooLarge' }, 2),
    ];
    expect(takeNewErrors('doc', first, seen)).toHaveLength(1);
    // NOTE(hackerwins): A full sync resends the same records as new objects.
    const resent = first.map((x) => ({ ...x, event: { ...x.event } }));
    expect(takeNewErrors('doc', resent, seen)).toHaveLength(0);
    const next = [
      ...resent,
      n('local-changes-dropped', { changes: [] }, 3),
      n('auth-error', { method: 'Watch' }, 4),
    ];
    expect(takeNewErrors('doc', next, seen)).toHaveLength(1);
  });

  it('keeps the errors of each document apart', () => {
    const seen = new Set<string>();
    const errors = [n('write-rejected', { code: 'ErrChangeTooLarge' }, 2)];
    expect(takeNewErrors('doc-a', errors, seen)).toHaveLength(1);
    expect(takeNewErrors('doc-b', errors, seen)).toHaveLength(1);
    expect(takeNewErrors('doc-a', errors, seen)).toHaveLength(0);
  });

  it('keys untimed errors by content and occurrence, not index', () => {
    const untimed = (code: string) =>
      ({
        event: { type: 'write-rejected', value: { code } },
      }) as unknown as Devtools.DocNotification;
    const seen = new Set<string>();
    expect(takeNewErrors('doc', [untimed('A')], seen)).toHaveLength(1);
    expect(
      takeNewErrors('doc', [untimed('A'), untimed('B')], seen),
    ).toHaveLength(1);
    // A second identical record is a new occurrence.
    expect(
      takeNewErrors('doc', [untimed('A'), untimed('B'), untimed('A')], seen),
    ).toHaveLength(1);
    // The cap drops the oldest: nothing left is new, so the pane stays shut.
    expect(
      takeNewErrors('doc', [untimed('B'), untimed('A')], seen),
    ).toHaveLength(0);
    expect(takeNewErrors('doc', [untimed('A')], seen)).toHaveLength(0);
    // A new record after the drop still opens the pane.
    expect(
      takeNewErrors('doc', [untimed('B'), untimed('A'), untimed('C')], seen),
    ).toHaveLength(1);

    const key = notificationKey('doc', untimed('A'));
    expect(key).toMatch(/^doc\|~write-rejected:[0-9a-f]{8}#0$/);
    expect(notificationKey('doc', untimed('A'), 1)).toBe(
      key.replace('#0', '#1'),
    );
    expect(notificationKey('doc', untimed('B'))).not.toBe(key);
    expect(notificationKey('doc', n('write-rejected', {}, 7), 3)).toBe(
      'doc|7|write-rejected',
    );
    expect(notificationKey('doc', n('write-rejected', {}, 0))).toBe(
      'doc|0|write-rejected',
    );
  });
});

describe('errorAnnouncement', () => {
  it('announces only errors stamped since the pane started watching', () => {
    const seen = new Set<string>();
    // A full sync replays an error recorded before the panel was watching.
    const replay = [
      n('connection-changed', 'connected', 5),
      n('write-rejected', { code: 'ErrChangeTooLarge' }, 10),
    ];
    const first = takeNewErrorEvents('doc', replay, seen);
    expect(first).toHaveLength(1);
    expect(
      errorAnnouncement(
        first.map((e) => e.notification),
        100,
      ),
    ).toBeUndefined();

    const next = [
      ...replay,
      n('connection-changed', 'disconnected', 150),
      n('local-changes-dropped', { changes: [{}] }, 200),
    ];
    const fresh = takeNewErrorEvents('doc', next, seen);
    expect(
      errorAnnouncement(
        fresh.map((e) => e.notification),
        100,
      ),
    ).toMatch(/^Local changes dropped: 1 local change was discarded/);
  });

  it('counts several new errors and names the latest', () => {
    const errors = [
      n('write-rejected', { code: 'ErrChangeTooLarge' }, 200),
      n('local-changes-dropped', { changes: [] }, 201),
    ];
    expect(errorAnnouncement(errors, 100)).toMatch(
      /^2 new errors\. Latest: Local changes dropped: /,
    );
    // Routine events never reach it: only errors are taken.
    expect(
      takeNewErrorEvents(
        'doc',
        [n('connection-changed', 'connected', 300)],
        new Set(),
      ),
    ).toEqual([]);
    // An error without a timestamp cannot be placed.
    const undated = {
      event: { type: 'write-rejected', value: {} },
    } as Devtools.DocNotification;
    expect(errorAnnouncement([undated], 0)).toBeUndefined();
  });
});
