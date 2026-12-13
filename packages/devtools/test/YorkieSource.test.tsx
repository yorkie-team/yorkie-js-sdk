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
  YorkieSourceProvider,
  isDocNotification,
  useDocEventsForReplay,
  useDocNotifications,
} from '../src/devtools/contexts/YorkieSource';
import {
  VersionNotice,
  getExtensionVersion,
  isVersionMismatch,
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
 * that reached state would throw while rendering.
 */
const Probe = () => {
  const { originalEvents } = useDocEventsForReplay();
  const notifications = useDocNotifications();
  return (
    <div>
      <span data-testid="events">{originalEvents.length}</span>
      <span data-testid="notifications">
        {notifications.map((n) => n.event.type).join(',')}
      </span>
    </div>
  );
};

describe('isVersionMismatch', () => {
  it('flags different releases', () => {
    expect(isVersionMismatch('0.7.31', '0.7.32')).toBe(true);
    expect(isVersionMismatch('0.7.32-rc.1', '0.7.32')).toBe(true);
  });

  it('accepts the same release, with or without a leading v', () => {
    expect(isVersionMismatch('0.7.32', '0.7.32')).toBe(false);
    expect(isVersionMismatch('v0.7.32', '0.7.32')).toBe(false);
  });

  it('stays quiet when either version is unknown', () => {
    expect(isVersionMismatch(undefined, '0.7.32')).toBe(false);
    expect(isVersionMismatch('0.7.32', undefined)).toBe(false);
    expect(isVersionMismatch('', '0.7.32')).toBe(false);
  });
});

describe('isDocNotification', () => {
  it('accepts an object with an event object', () => {
    expect(isDocNotification({ event: { type: 'x' }, timestamp: 0 })).toBe(
      true,
    );
  });

  it('rejects anything the Notifications tab cannot read', () => {
    for (const value of [null, undefined, 'x', 1, {}, { event: null }]) {
      expect(isDocNotification(value)).toBe(false);
    }
    expect(isDocNotification({ event: 'connected' })).toBe(false);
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

    send({ msg: 'doc::sync::full', docKey: 'doc-1', events: [[]] });
    send({ msg: 'doc::sync::partial', docKey: 'doc-1', event: [] });
    expect(screen.getByTestId('events').textContent).toBe('2');

    send({ msg: 'doc::notification::partial', docKey: 'doc-1' });
    send({
      msg: 'doc::notification::partial',
      docKey: 'doc-1',
      notification: { event: null },
    });
    send({
      msg: 'doc::notification::full',
      docKey: 'doc-1',
      notifications: [null, { event: { type: 'connection-changed' } }],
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

  it('shows the version notice only when the releases differ', () => {
    stubChrome('0.7.32');
    render(
      <YorkieSourceProvider>
        <VersionNotice />
      </YorkieSourceProvider>,
    );
    expect(screen.queryByRole('status')).toBeNull();

    send({ msg: 'doc::available', docKey: 'doc-1', sdkVersion: '0.7.31' });
    expect(screen.getByRole('status').textContent).toContain(
      '@yorkie-js/sdk v0.7.31',
    );
    expect(screen.getByRole('status').textContent).toContain('Devtools is');

    send({ msg: 'doc::available', docKey: 'doc-1', sdkVersion: '0.7.32' });
    expect(screen.queryByRole('status')).toBeNull();

    // NOTE(hackerwins): An older SDK announces no version; the notice must not
    // keep the version the previous page sent.
    send({ msg: 'doc::available', docKey: 'doc-1', sdkVersion: '0.7.31' });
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
