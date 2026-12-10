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
  channelKeyFor,
  deriveDocumentKey,
  documentKeyMax,
  hash32,
  isValidDocumentKey,
} from '../../src/key';

describe('deriveDocumentKey', () => {
  it('prefixes host and path and replaces disallowed characters', () => {
    expect(
      deriveDocumentKey({
        host: 'blog.example.com',
        pathname: '/posts/hello world',
      }),
    ).toBe('comments-blog.example.com-posts-hello-world');
  });

  it('trims trailing dashes so /post and /post/ share a thread', () => {
    const a = deriveDocumentKey({ host: 'example.com', pathname: '/post/' });
    const b = deriveDocumentKey({ host: 'example.com', pathname: '/post' });
    expect(a).toBe('comments-example.com-post');
    expect(b).toBe(a);
  });

  it('ignores query strings and hashes (only host and pathname are read)', () => {
    const url = new URL('https://example.com:8443/a/b?utm=1#top');
    expect(deriveDocumentKey(url)).toBe('comments-example.com-8443-a-b');
  });

  it('keeps unreserved characters and replaces percent-escapes', () => {
    expect(
      deriveDocumentKey({ host: 'x.io', pathname: '/~me/a_b.c/%E2%9C%93' }),
    ).toBe('comments-x.io-~me-a_b.c--E2-9C-93');
  });

  it('cuts long paths to 120 characters and keeps them apart by hash', () => {
    const long = '/docs/' + 'section/'.repeat(30);
    const a = deriveDocumentKey({ host: 'example.com', pathname: long + 'a' });
    const b = deriveDocumentKey({ host: 'example.com', pathname: long + 'b' });
    expect(a.length).toBeLessThanOrEqual(documentKeyMax);
    expect(b.length).toBeLessThanOrEqual(documentKeyMax);
    expect(a).not.toBe(b);
    expect(a.endsWith('-' + hash32('example.com' + long + 'a'))).toBe(true);
    expect(isValidDocumentKey(a)).toBe(true);
  });

  it('always yields a valid key', () => {
    for (const pathname of ['/', '', '/é/日本/🙂', '/' + '-'.repeat(300)]) {
      const key = deriveDocumentKey({ host: 'h.example', pathname });
      expect(isValidDocumentKey(key)).toBe(true);
    }
  });
});

describe('isValidDocumentKey', () => {
  it('accepts 4 to 120 unreserved characters', () => {
    expect(isValidDocumentKey('abcd')).toBe(true);
    expect(isValidDocumentKey('a'.repeat(120))).toBe(true);
    expect(isValidDocumentKey('abc')).toBe(false);
    expect(isValidDocumentKey('a'.repeat(121))).toBe(false);
    expect(isValidDocumentKey('has space')).toBe(false);
    expect(isValidDocumentKey('slash/key')).toBe(false);
  });
});

describe('channelKeyFor', () => {
  it('differs from the document key and has no path separator', () => {
    expect(channelKeyFor('comments-blog.example.com-a')).toBe(
      'readers-comments-blog-example-com-a',
    );
    expect(channelKeyFor('my-thread')).not.toBe('my-thread');
  });
});

describe('hash32', () => {
  it('is stable and eight hex digits', () => {
    expect(hash32('')).toBe('811c9dc5');
    expect(hash32('a')).toMatch(/^[0-9a-f]{8}$/);
    expect(hash32('a')).toBe(hash32('a'));
    expect(hash32('a')).not.toBe(hash32('b'));
  });
});
