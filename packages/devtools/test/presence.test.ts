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

// NOTE(hackerwins): The Presence tab reaches `port.ts` through its contexts,
// and that module talks to `chrome` as it loads.
vi.mock('../src/port', () => ({
  connectPort: () => undefined,
  sendToSDK: () => undefined,
}));
import { presenceChildAccessor } from '../src/devtools/components/PresenceTree';
import type { UserNode } from '../src/devtools/components/PresenceTree';
import {
  readSelectedPresence,
  readSelfID,
} from '../src/devtools/tabs/Presence';
import {
  changeActors,
  presenceColor,
  presenceName,
  shortClientID,
} from '../src/devtools/presence';

describe('presenceChildAccessor', () => {
  const user: UserNode = {
    id: '6729a1b2c3d4e5f60718293a',
    type: 'USER',
    clientID: '6729a1b2c3d4e5f60718293a',
    presence: { 'cursor-color': '#f27b2f', name: 'yorkie' },
  };

  it('keeps a presence key that contains a dash', () => {
    const nodes = presenceChildAccessor(user);
    const node = nodes.find((n) => n.key === 'cursor-color');
    expect(node).toBeDefined();
    expect(node.clientID).toBe(user.clientID);
    // NOTE(hackerwins): The panel looks the value up again from these two
    // fields when the presence changes, so they must round-trip.
    expect(user.presence[node.key]).toBe('#f27b2f');
  });

  it('gives each key of a client its own id', () => {
    const ids = presenceChildAccessor(user).map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('has no children for a presence value', () => {
    const [child] = presenceChildAccessor(user);
    expect(presenceChildAccessor(child)).toBeNull();
  });
});

describe('readSelectedPresence', () => {
  const clientID = '6729a1b2c3d4e5f60718293a';
  const user: UserNode = {
    id: clientID,
    type: 'USER',
    clientID,
    presence: { 'cursor-color': '#f27b2f', name: 'yorkie' },
  };
  const selected = presenceChildAccessor(user).find(
    (n) => n.key === 'cursor-color',
  );

  it('reads the latest value of a key that contains a dash', () => {
    const doc = {
      getPresence: (id: string) =>
        id === clientID
          ? { 'cursor-color': '#000000', name: 'yorkie' }
          : undefined,
    };
    expect(readSelectedPresence(doc, selected)).toEqual({ value: '#000000' });
  });

  it('reports a client that is gone', () => {
    const doc = { getPresence: () => undefined };
    expect(readSelectedPresence(doc, selected)).toBeUndefined();
  });
});

describe('presenceColor', () => {
  it('accepts plain CSS colors', () => {
    for (const color of [
      '#f27b2f',
      '#FFF',
      '#11223344',
      'rgb(48, 164, 108)',
      'rgba(0 144 255 / 50%)',
      'hsl(210deg, 50%, 40%)',
      'tomato',
    ]) {
      expect(presenceColor({ color })).toBe(color);
    }
  });

  it('rejects anything that is not plainly a color', () => {
    for (const color of [
      'red; background: url(https://x)',
      'url(https://x)',
      'var(--accent)',
      'expression(alert(1))',
      '#12',
      '"red"',
      'rgb(1,2)',
      'transparent',
      'inherit',
      '',
      'a'.repeat(100),
    ]) {
      expect(presenceColor({ color })).toBeUndefined();
    }
    expect(presenceColor({ color: 42 })).toBeUndefined();
    expect(presenceColor({ cursorColor: '#fff' })).toBeUndefined();
    expect(presenceColor(null)).toBeUndefined();
    expect(
      presenceColor([] as unknown as Record<string, unknown>),
    ).toBeUndefined();
  });
});

describe('presenceName', () => {
  it('reads name, username or displayName, in that order', () => {
    expect(presenceName({ name: 'Bob', username: 'bob' })).toBe('Bob');
    expect(presenceName({ username: 'bob' })).toBe('bob');
    expect(presenceName({ displayName: ' Carol ' })).toBe('Carol');
    expect(presenceName({ name: '', username: 'bob' })).toBe('bob');
  });

  it('ignores names that are not strings and shortens long ones', () => {
    expect(presenceName({ name: { first: 'Bob' } })).toBeUndefined();
    expect(presenceName(undefined)).toBeUndefined();
    expect(presenceName({ name: 'x'.repeat(100) })).toHaveLength(40);
  });
});

describe('shortClientID', () => {
  it('keeps the last six characters', () => {
    expect(shortClientID('6729a1b2c3d4e5f60718293a')).toBe('18293a');
    expect(shortClientID('abc')).toBe('abc');
    expect(shortClientID(undefined)).toBe('');
  });
});

describe('changeActors', () => {
  it('collects the actors of the changes in a batch', () => {
    const actors = changeActors([
      { actor: 'a' },
      { actor: undefined },
      null as unknown as { actor?: unknown },
      { actor: 'b' },
      { value: { clientID: 'c', presence: {} } },
      { value: { clientID: 7 } },
    ]);
    expect([...actors]).toEqual(['a', 'b', 'c']);
    expect(changeActors(undefined).size).toBe(0);
  });
});

describe('readSelfID', () => {
  it('reads the actor of the replayed document', () => {
    const doc = { getChangeID: () => ({ getActorID: () => 'self' }) };
    expect(readSelfID(doc)).toBe('self');
  });

  it('reports nothing when the document cannot say', () => {
    const doc = {
      getChangeID: (): { getActorID(): string } => {
        throw new Error('no change ID');
      },
    };
    expect(readSelfID(doc)).toBeUndefined();
  });
});
