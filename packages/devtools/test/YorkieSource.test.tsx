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

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

const { handlers } = vi.hoisted(() => ({
  handlers: [] as Array<(message: unknown) => void>,
}));
vi.mock('../src/port', () => ({
  connectPort: (onMessage: (message: unknown) => void) => {
    handlers.push(onMessage);
  },
  sendToSDK: () => undefined,
}));

import {
  MaxNotifications,
  YorkieSourceProvider,
  isDocNotification,
  isReplayEventList,
  useDocEventsForReplay,
  useDocNotifications,
} from '../src/devtools/contexts/YorkieSource';
import {
  VersionNotice,
  getExtensionVersion,
  isSDKNewer,
} from '../src/devtools/components/VersionNotice';

const send = (message: unknown) => {
  act(() => {
    handlers[handlers.length - 1](message);
  });
};

const stubChrome = (manifestVersion?: string) => {
  vi.stubGlobal('chrome', {
    devtools: { inspectedWindow: { tabId: 1 } },
    tabs: { onUpdated: { addListener: vi.fn(), removeListener: vi.fn() } },
    runtime:
      manifestVersion === undefined
        ? {}
        : { getManifest: () => ({ version: manifestVersion }) },
  });
};

/**
 * `Probe` reads the panel state the way the tabs do, so a malformed message
 * that reached state would throw while rendering. `useDocEventsForReplay`
 * runs the scope lookup on every entry, and History reads `event[0].source`.
 */
const Probe = () => {
  const { originalEvents } = useDocEventsForReplay();
  const notifications = useDocNotifications();
  return (
    <div>
      <span data-testid="events">{originalEvents.length}</span>
      <span data-testid="sources">
        {originalEvents
          .map((e) => `${e.event[0].source ?? '-'}:${e.scope}`)
          .join(',')}
      </span>
      <span data-testid="notifications">
        {notifications.map((n) => n.event.type).join(',')}
      </span>
    </div>
  );
};

describe('isSDKNewer', () => {
  it('flags an SDK newer than the extension', () => {
    expect(isSDKNewer('0.7.33', '0.7.32')).toBe(true);
    expect(isSDKNewer('0.8.0', '0.7.32')).toBe(true);
    expect(isSDKNewer('1.0.0', '0.7.32')).toBe(true);
    expect(isSDKNewer('v0.7.33', '0.7.32')).toBe(true);
  });

  it('stays quiet for the same or an older SDK', () => {
    expect(isSDKNewer('0.7.32', '0.7.32')).toBe(false);
    expect(isSDKNewer('v0.7.32', '0.7.32')).toBe(false);
    expect(isSDKNewer('0.7.31', '0.7.32')).toBe(false);
    expect(isSDKNewer('0.6.40', '0.7.32')).toBe(false);
  });

  it('ranks a pre-release below its release', () => {
    expect(isSDKNewer('0.7.32-rc.1', '0.7.32')).toBe(false);
    expect(isSDKNewer('0.7.32', '0.7.32-rc.1')).toBe(true);
    expect(isSDKNewer('0.7.33-rc.1', '0.7.32')).toBe(true);
  });

  it('stays quiet when either version is unknown or malformed', () => {
    expect(isSDKNewer(undefined, '0.7.32')).toBe(false);
    expect(isSDKNewer('0.7.33', undefined)).toBe(false);
    expect(isSDKNewer('', '0.7.32')).toBe(false);
    expect(isSDKNewer('0.8', '0.7.32')).toBe(false);
    expect(isSDKNewer('latest', '0.7.32')).toBe(false);
    expect(isSDKNewer('0.8.0', 'dev')).toBe(false);
    expect(isSDKNewer(`0.8.0-${'a'.repeat(64)}`, '0.7.32')).toBe(false);
  });
});

describe('isReplayEventList', () => {
  it('accepts a non-empty list of typed events', () => {
    expect(isReplayEventList([{ type: 'snapshot', source: 'local' }])).toBe(
      true,
    );
  });

  it('rejects anything History cannot read', () => {
    for (const value of [
      [],
      [null],
      [1],
      [[]],
      [[null]],
      [{}],
      [{ type: 1 }],
      'x',
      null,
    ]) {
      expect(isReplayEventList(value)).toBe(false);
    }
  });
});

describe('isDocNotification', () => {
  it('accepts an object with a typed event object', () => {
    expect(isDocNotification({ event: { type: 'x' }, timestamp: 0 })).toBe(
      true,
    );
  });

  it('rejects anything the Notifications tab cannot read', () => {
    for (const value of [null, undefined, 'x', 1, {}, { event: null }]) {
      expect(isDocNotification(value)).toBe(false);
    }
    expect(isDocNotification({ event: 'connected' })).toBe(false);
    expect(isDocNotification({ event: {} })).toBe(false);
    expect(isDocNotification({ event: { type: { x: 1 } } })).toBe(false);
  });
});

describe('YorkieSourceProvider', () => {
  beforeEach(() => {
    handlers.length = 0;
  });

  afterEach(() => {
    // NOTE(hackerwins): The provider removes its `chrome` listener on unmount,
    // so unmount before the stub goes away.
    cleanup();
    vi.unstubAllGlobals();
  });

  it('drops malformed sync and notification messages', () => {
    stubChrome('0.7.32');
    render(
      <YorkieSourceProvider>
        <Probe />
      </YorkieSourceProvider>,
    );
    send({ msg: 'doc::available', docKey: 'doc-1' });

    send({ msg: 'doc::sync::full', docKey: 'doc-1', events: 'garbage' });
    send({ msg: 'doc::sync::full', docKey: 'doc-1' });
    send({ msg: 'doc::sync::partial', docKey: 'doc-1', event: { type: 'x' } });
    send({ msg: 'doc::sync::partial', docKey: 'doc-1', event: 'x' });
    expect(screen.getByTestId('events').textContent).toBe('0');

    for (const events of [[[]], [null], [[null]], [1], [[{}]]]) {
      send({ msg: 'doc::sync::full', docKey: 'doc-1', events });
    }
    // NOTE(hackerwins): One bad entry drops the whole list, so the replay
    // never shows a document with a gap in its history.
    send({
      msg: 'doc::sync::full',
      docKey: 'doc-1',
      events: [[{ type: 'snapshot', source: 'local' }], []],
    });
    for (const event of [[], [null], [1], [{ source: 'local' }]]) {
      send({ msg: 'doc::sync::partial', docKey: 'doc-1', event });
    }
    expect(screen.getByTestId('events').textContent).toBe('0');

    send({
      msg: 'doc::sync::full',
      docKey: 'doc-1',
      events: [[{ type: 'snapshot', source: 'local' }]],
    });
    send({
      msg: 'doc::sync::partial',
      docKey: 'doc-1',
      event: [{ type: 'presence-changed', source: 'remote' }],
    });
    expect(screen.getByTestId('events').textContent).toBe('2');
    expect(screen.getByTestId('sources').textContent).toBe(
      'local:root,remote:presence',
    );

    send({ msg: 'doc::notification::partial', docKey: 'doc-1' });
    send({
      msg: 'doc::notification::partial',
      docKey: 'doc-1',
      notification: { event: null },
    });
    send({
      msg: 'doc::notification::full',
      docKey: 'doc-1',
      notifications: [
        null,
        { event: { type: { x: 1 } } },
        { event: { type: 'connection-changed' } },
      ],
    });
    send({
      msg: 'doc::notification::partial',
      docKey: 'doc-1',
      notification: { event: { type: 'auth-error' }, timestamp: 0 },
    });
    expect(screen.getByTestId('notifications').textContent).toBe(
      'connection-changed,auth-error',
    );
  });

  it('keeps only the latest notifications', () => {
    stubChrome('0.7.32');
    render(
      <YorkieSourceProvider>
        <Probe />
      </YorkieSourceProvider>,
    );
    send({ msg: 'doc::available', docKey: 'doc-1' });
    const notification = (i: number) => ({
      event: { type: `n${i}` },
      timestamp: i,
    });
    const shown = () =>
      screen.getByTestId('notifications').textContent!.split(',');

    send({
      msg: 'doc::notification::full',
      docKey: 'doc-1',
      notifications: Array.from({ length: MaxNotifications + 100 }, (_, i) =>
        notification(i),
      ),
    });
    expect(shown()).toHaveLength(MaxNotifications);
    expect(shown()[0]).toBe('n100');
    expect(shown()[MaxNotifications - 1]).toBe(`n${MaxNotifications + 99}`);

    for (let i = 0; i < 3; i++) {
      send({
        msg: 'doc::notification::partial',
        docKey: 'doc-1',
        notification: notification(MaxNotifications + 100 + i),
      });
    }
    expect(shown()).toHaveLength(MaxNotifications);
    expect(shown()[0]).toBe('n103');
    expect(shown()[MaxNotifications - 1]).toBe(`n${MaxNotifications + 102}`);
  });

  it('shows the version notice only when the SDK is newer', () => {
    stubChrome('0.7.32');
    render(
      <YorkieSourceProvider>
        <VersionNotice />
      </YorkieSourceProvider>,
    );
    expect(screen.queryByRole('status')).toBeNull();

    send({ msg: 'doc::available', docKey: 'doc-1', sdkVersion: '0.8.0' });
    expect(screen.getByRole('status').textContent).toBe(
      'This page runs @yorkie-js/sdk v0.8.0, newer than Devtools v0.7.32. ' +
        'Some views may be incomplete until Devtools updates.',
    );

    send({ msg: 'doc::available', docKey: 'doc-1', sdkVersion: '0.7.31' });
    expect(screen.queryByRole('status')).toBeNull();

    // NOTE(hackerwins): An older SDK announces no version; the notice must not
    // keep the version the previous page sent.
    send({ msg: 'doc::available', docKey: 'doc-1', sdkVersion: '0.8.0' });
    send({ msg: 'doc::available', docKey: 'doc-1' });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('reads no extension version when getManifest is missing', () => {
    stubChrome();
    expect(getExtensionVersion()).toBeUndefined();
    vi.stubGlobal('chrome', undefined);
    expect(getExtensionVersion()).toBeUndefined();
  });
});
