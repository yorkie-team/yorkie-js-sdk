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

/**
 * `Identity` is a visitor's browser-local identity. It lets a visitor delete
 * their own comments and toggle their own reactions in this browser. It is a
 * convenience, not authentication: anyone with the API key can write the
 * thread.
 */
export type Identity = { id: string; name: string };

export const identityStorageKey = 'yorkie-widgets:identity';
export const nameMax = 40;

/**
 * `idPattern` is the shape of a visitor or comment id. Ids become object
 * keys, which must not contain `.`.
 */
export const idPattern = /^[A-Za-z0-9_-]{1,64}$/;

// Control characters, zero-width space, direction marks (the Arabic letter
// mark too), the word joiner and invisible operators, the soft hyphen,
// Hangul fillers and other blank letters, line and paragraph
// separators, bidi embeddings and isolates, and the BOM. Zero-width
// (non-)joiners stay: compound emoji and some scripts need them.
const unsafe =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\u3164\ufeff\uffa0]/g;

/**
 * `markRun` matches combining marks past the fourth on one base character.
 * Unbounded runs ("Zalgo" text) stack far above and below the line and
 * paint over the host page; four covers real scripts (Vietnamese, Thai,
 * pointed Hebrew).
 */
export const markRun = /(\p{M}{4})\p{M}+/gu;

/**
 * `cleanName` strips unsafe characters, collapses blanks and cuts the name to
 * `nameMax` code points.
 */
export function cleanName(raw: string): string {
  const flat = raw
    .slice(0, nameMax * 4) // a stored name can be any size
    .replace(/[\ud800-\udbff]$/, '')
    .replace(unsafe, '')
    .replace(markRun, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return [...flat].slice(0, nameMax).join('').trim();
}

/**
 * `newId` is a random identifier for a visitor or a comment.
 */
export function newId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * `IdentityStore` keeps the visitor's identity in `localStorage` and falls
 * back to memory when storage is blocked (private windows, sandboxed frames,
 * cleared site data), so the widget works either way.
 */
export class IdentityStore {
  private memory: Identity | undefined;
  // Whether `memory` came from, or reached, storage.
  private persisted = false;

  constructor(private storage: () => Storage | undefined = defaultStorage) {}

  /**
   * `load` returns the stored identity, or undefined before the first post.
   */
  public load(): Identity | undefined {
    if (this.memory) return this.memory;
    try {
      const raw = this.storage()?.getItem(identityStorageKey);
      if (!raw) return undefined;
      const value = JSON.parse(raw);
      // Any other shape (a dotted id cannot key a reaction) is a first visit.
      if (typeof value?.id === 'string' && idPattern.test(value.id)) {
        this.persisted = true;
        this.memory = {
          id: value.id,
          name: typeof value.name === 'string' ? cleanName(value.name) : '',
        };
      }
    } catch {
      // Unreadable or malformed storage: behave as a first visit.
    }
    return this.memory;
  }

  /**
   * `forget` drops the cached identity so the next `load` reads storage
   * again. Another tab may have created or renamed it. An identity that
   * never reached storage stays unless storage now holds one: losing it
   * would cost this visitor Delete on their own comments.
   */
  public forget(): void {
    const memoryOnly = this.persisted ? undefined : this.memory;
    this.memory = undefined;
    this.persisted = false;
    if (memoryOnly && !this.load()) this.memory = memoryOnly;
  }

  /**
   * `ensure` returns the identity, creating it on first use. A non-empty
   * `name` replaces the stored name.
   */
  public ensure(name?: string): Identity {
    const current = this.load();
    const cleaned = name === undefined ? undefined : cleanName(name);
    const next: Identity = {
      id: current?.id ?? newId(),
      name: cleaned ? cleaned : (current?.name ?? ''),
    };
    if (!current || current.name !== next.name) this.save(next);
    return next;
  }

  private save(identity: Identity): void {
    this.memory = identity;
    try {
      const storage = this.storage();
      storage?.setItem(identityStorageKey, JSON.stringify(identity));
      this.persisted = !!storage;
    } catch {
      this.persisted = false;
      // Storage full or blocked: the identity lives for this page view.
    }
  }
}

/**
 * `identities` is the page's one identity store, shared by every widget
 * that signs what a visitor writes: a name set in comments shows on the
 * next note, and the other way round, without a reload.
 */
export const identities = new IdentityStore();

/**
 * `defaultStorage` is `localStorage`, or undefined where reading it throws.
 */
function defaultStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
