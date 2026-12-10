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
import { describe, expect, it } from 'vitest';
import {
  cleanName,
  identityStorageKey,
  IdentityStore,
  nameMax,
} from '../../src/identity';

/**
 * `memoryStorage` is an in-memory `Storage`.
 */
function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, String(value)),
  };
}

describe('IdentityStore', () => {
  it('has no identity before the first post', () => {
    const store = new IdentityStore(() => memoryStorage());
    expect(store.load()).toBeUndefined();
  });

  it('creates an identity once and stores it as JSON', () => {
    const storage = memoryStorage();
    const store = new IdentityStore(() => storage);
    const me = store.ensure('mina');
    expect(me.name).toBe('mina');
    expect(me.id).toBeTruthy();
    expect(JSON.parse(storage.getItem(identityStorageKey)!)).toEqual(me);

    const again = new IdentityStore(() => storage).load();
    expect(again).toEqual(me);
  });

  it('keeps the id and updates the name', () => {
    const storage = memoryStorage();
    const store = new IdentityStore(() => storage);
    const first = store.ensure('mina');
    const second = store.ensure('  Mina  K ');
    expect(second.id).toBe(first.id);
    expect(second.name).toBe('Mina K');
    expect(store.ensure('').name).toBe('Mina K');
    expect(store.ensure().name).toBe('Mina K');
  });

  it('rereads storage after forget, so tabs converge', () => {
    const storage = memoryStorage();
    const store = new IdentityStore(() => storage);
    store.ensure('ana');
    storage.setItem(
      identityStorageKey,
      JSON.stringify({ id: 'other-tab', name: 'jkim' }),
    );
    expect(store.load()?.id).not.toBe('other-tab');
    store.forget();
    expect(store.load()).toEqual({ id: 'other-tab', name: 'jkim' });
  });

  it('works in memory when storage throws', () => {
    const blocked = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    } as unknown as Storage;
    const store = new IdentityStore(() => blocked);
    const me = store.ensure('guest');
    expect(store.load()).toEqual(me);
  });

  it('works without any storage', () => {
    const store = new IdentityStore(() => undefined);
    expect(store.ensure().id).toBe(store.ensure().id);
  });

  it('treats malformed storage as a first visit', () => {
    const storage = memoryStorage();
    storage.setItem(identityStorageKey, '{not json');
    expect(new IdentityStore(() => storage).load()).toBeUndefined();
    storage.setItem(identityStorageKey, JSON.stringify({ name: 'no id' }));
    expect(new IdentityStore(() => storage).load()).toBeUndefined();
    // A dotted id cannot key a reaction, so it would fail silently.
    storage.setItem(identityStorageKey, JSON.stringify({ id: 'a.b' }));
    expect(new IdentityStore(() => storage).load()).toBeUndefined();
  });

  it('keeps a memory-only identity when another tab clears storage', () => {
    const storage = memoryStorage();
    const full = {
      ...storage,
      getItem: (key: string) => storage.getItem(key),
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    } as Storage;
    const store = new IdentityStore(() => full);
    const me = store.ensure('guest');
    store.forget(); // storage event with key null: localStorage.clear()
    expect(store.load()).toEqual(me);

    // Once storage holds an identity, the tab converges on it.
    storage.setItem(
      identityStorageKey,
      JSON.stringify({ id: 'other-tab', name: 'jkim' }),
    );
    store.forget();
    expect(store.load()?.id).toBe('other-tab');
  });
});

describe('cleanName', () => {
  it('collapses blanks, strips control characters and caps the length', () => {
    expect(cleanName('mi\u2060na\u061c')).toBe('mina');
    expect(cleanName('\u3164')).toBe('');
    expect(cleanName('a' + '\u0301'.repeat(30))).toBe('a' + '\u0301'.repeat(4));
    // A stored name is cut before cleaning; only its head counts.
    expect(cleanName(' '.repeat(nameMax * 4) + 'tail')).toBe('');
    expect(cleanName(' a\u0000b\u202e c \n d ')).toBe('ab c d');
    expect([...cleanName('🙂'.repeat(60))].length).toBe(nameMax);
  });
});
