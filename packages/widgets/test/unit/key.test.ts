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
  annotationsKeyPrefix,
  channelKeyFor,
  deriveDocumentKey,
  documentKeyMax,
  hash32,
  isValidDocumentKey,
  presenceKeyPrefix,
  viewsKeyPrefix,
} from '../../src/key';

describe('deriveDocumentKey', () => {
  const h = (raw: string) => '-' + hash32(raw);

  it('prefixes host and path, replaces disallowed characters, adds a hash', () => {
    expect(
      deriveDocumentKey({
        host: 'blog.example.com',
        pathname: '/posts/hello world',
      }),
    ).toBe(
      'comments-blog.example.com-posts-hello-world' +
        h('blog.example.com/posts/hello world'),
    );
  });

  it('keeps /2024/post and /2024-post apart', () => {
    const a = deriveDocumentKey({
      host: 'example.com',
      pathname: '/2024/post',
    });
    const b = deriveDocumentKey({
      host: 'example.com',
      pathname: '/2024-post',
    });
    expect(a).not.toBe(b);
  });

  it('drops trailing slashes so /post and /post/ share a thread', () => {
    const a = deriveDocumentKey({ host: 'example.com', pathname: '/post/' });
    const b = deriveDocumentKey({ host: 'example.com', pathname: '/post' });
    expect(a).toBe('comments-example.com-post' + h('example.com/post'));
    expect(b).toBe(a);
  });

  it('drops a last index.html or index.htm in any case', () => {
    const at = (pathname: string) =>
      deriveDocumentKey({ host: 'example.com', pathname });
    const blog = at('/blog');
    expect(blog).toBe('comments-example.com-blog' + h('example.com/blog'));
    expect(at('/blog/')).toBe(blog);
    expect(at('/blog/index.html')).toBe(blog);
    expect(at('/blog/INDEX.HTM')).toBe(blog);
    expect(at('/blog/index.html/')).toBe(blog);
    expect(at('/blog/index.html//')).toBe(blog);
    expect(at('/index.html')).toBe(at('/'));
    expect(at('/index.html/')).toBe(at('/'));
    expect(at('/blogindex.html')).not.toBe(blog);
    expect(at('/index.html/more')).not.toBe(at('/more'));
  });

  it('lowercases the host and keeps the port', () => {
    const a = deriveDocumentKey({ host: 'Example.COM:8443', pathname: '/a' });
    const b = deriveDocumentKey({ host: 'example.com:8443', pathname: '/a' });
    expect(a).toBe(b);
    expect(a).not.toBe(
      deriveDocumentKey({ host: 'example.com', pathname: '/a' }),
    );
  });

  it('keeps the case of the path', () => {
    const a = deriveDocumentKey({ host: 'example.com', pathname: '/Post' });
    const b = deriveDocumentKey({ host: 'example.com', pathname: '/post' });
    expect(a).not.toBe(b);
  });

  it('decodes escapes of unreserved characters', () => {
    const at = (pathname: string) =>
      deriveDocumentKey({ host: 'example.com', pathname });
    expect(at('/%7eme')).toBe(at('/~me'));
    expect(at('/%7Eme')).toBe(at('/~me'));
    expect(at('/a%2Db%5fc%2e')).toBe(at('/a-b_c.'));
    expect(at('/%41')).toBe(at('/A'));
  });

  it('uppercases other escapes but never decodes %2F', () => {
    const at = (pathname: string) =>
      deriveDocumentKey({ host: 'example.com', pathname });
    expect(at('/a%2fb')).toBe(at('/a%2Fb'));
    expect(at('/a%2Fb')).not.toBe(at('/a/b'));
    expect(at('/%e2%9c%93')).toBe(at('/%E2%9C%93'));
  });

  it('leaves malformed escapes as they are', () => {
    const at = (pathname: string) =>
      deriveDocumentKey({ host: 'example.com', pathname });
    for (const pathname of ['/%zz', '/%', '/a%2', '/%%41', '/%E2%9C']) {
      expect(() => at(pathname)).not.toThrow();
      expect(isValidDocumentKey(at(pathname))).toBe(true);
    }
    expect(at('/%zz')).toBe('comments-example.com--zz' + h('example.com/%zz'));
    expect(at('/%%41')).toBe(at('/%A'));
  });

  it('ignores query strings and hashes (only host and pathname are read)', () => {
    const url = new URL('https://example.com:8443/a/b?utm=1#top');
    expect(deriveDocumentKey(url)).toBe(
      'comments-example.com-8443-a-b' + h('example.com:8443/a/b'),
    );
  });

  it('keeps unreserved characters and replaces percent-escapes', () => {
    const pathname = '/~me/a_b.c/%E2%9C%93';
    expect(deriveDocumentKey({ host: 'x.io', pathname })).toBe(
      'comments-x.io-~me-a_b.c--E2-9C-93' + h('x.io' + pathname),
    );
  });

  it('cuts long paths to 120 characters and keeps them apart by hash', () => {
    const long = '/docs/' + 'section/'.repeat(30);
    const a = deriveDocumentKey({ host: 'example.com', pathname: long + 'a' });
    const b = deriveDocumentKey({ host: 'example.com', pathname: long + 'b' });
    expect(a.length).toBeLessThanOrEqual(documentKeyMax);
    expect(b.length).toBeLessThanOrEqual(documentKeyMax);
    expect(a).not.toBe(b);
    expect(a.endsWith(h('example.com' + long + 'a'))).toBe(true);
    expect(isValidDocumentKey(a)).toBe(true);
  });

  it('always yields a valid key', () => {
    for (const pathname of ['/', '', '/é/日本/🙂', '/' + '-'.repeat(300)]) {
      const key = deriveDocumentKey({ host: 'h.example', pathname });
      expect(isValidDocumentKey(key)).toBe(true);
    }
  });
});

describe('deriveDocumentKey with the views prefix', () => {
  const h = (raw: string) => '-' + hash32(raw);
  const views = (host: string, pathname: string) =>
    deriveDocumentKey({ host, pathname }, viewsKeyPrefix);

  it('keeps comments- as the default prefix', () => {
    const page = { host: 'example.com', pathname: '/post' };
    expect(deriveDocumentKey(page)).toBe(deriveDocumentKey(page, 'comments-'));
  });

  it('differs from the comments key only in the prefix', () => {
    const page = { host: 'blog.example.com', pathname: '/posts/hello world' };
    expect(deriveDocumentKey(page, viewsKeyPrefix)).toBe(
      'views-blog.example.com-posts-hello-world' +
        h('blog.example.com/posts/hello world'),
    );
    expect(deriveDocumentKey(page, viewsKeyPrefix).slice(6)).toBe(
      deriveDocumentKey(page).slice(9),
    );
  });

  it('normalizes the location the same way', () => {
    const post = views('example.com', '/blog');
    expect(post).toBe('views-example.com-blog' + h('example.com/blog'));
    expect(views('Example.COM', '/blog/')).toBe(post);
    expect(views('example.com', '/blog/INDEX.HTML')).toBe(post);
    expect(views('example.com', '/%62log')).toBe(post);
    expect(views('example.com', '/2024/post')).not.toBe(
      views('example.com', '/2024-post'),
    );
  });

  it('cuts long paths to 120 characters and keeps them apart by hash', () => {
    const long = '/docs/' + 'section/'.repeat(30);
    const a = views('example.com', long + 'a');
    const b = views('example.com', long + 'b');
    // The cut lands on a `-` here, which is trimmed: one under the limit.
    expect(a.length).toBe(documentKeyMax - 1);
    expect(a.startsWith('views-example.com-docs-section-')).toBe(true);
    expect(a.endsWith(h('example.com' + long + 'a'))).toBe(true);
    expect(a).not.toBe(b);
    expect(isValidDocumentKey(a)).toBe(true);
    for (const pathname of ['/', '', '/é/日本/🙂', '/' + '-'.repeat(300)]) {
      expect(isValidDocumentKey(views('h.example', pathname))).toBe(true);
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
      'readers-comments-blog-example-com-a-' +
        hash32('comments-blog.example.com-a'),
    );
    expect(channelKeyFor('my-thread')).not.toBe('my-thread');
  });

  it('keeps a.b and a-b apart', () => {
    expect(channelKeyFor('thread.a.b')).not.toBe(channelKeyFor('thread-a-b'));
  });

  it('fits 120 characters for document keys of 113 to 120', () => {
    const seen = new Set<string>();
    for (let n = 113; n <= documentKeyMax; n++) {
      const key = channelKeyFor('k'.repeat(n));
      expect(key.length).toBeLessThanOrEqual(documentKeyMax);
      expect(isValidDocumentKey(key)).toBe(true);
      expect(key.includes('.')).toBe(false);
      seen.add(key);
    }
    expect(seen.size).toBe(documentKeyMax - 113 + 1);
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

describe('deriveDocumentKey with the presence prefix', () => {
  it('differs from the other keys of the page only in the prefix', () => {
    const page = { host: 'blog.example.com', pathname: '/posts/hello world' };
    const key = deriveDocumentKey(page, presenceKeyPrefix);
    expect(key).toBe(
      'presence-blog.example.com-posts-hello-world' +
        '-' +
        hash32('blog.example.com/posts/hello world'),
    );
    expect(isValidDocumentKey(key)).toBe(true);
    expect(key.slice(9)).toBe(deriveDocumentKey(page).slice(9));
    expect(key.slice(9)).toBe(deriveDocumentKey(page, viewsKeyPrefix).slice(6));
  });
});

describe('deriveDocumentKey with the annotations prefix', () => {
  it('differs from the other keys of the page only in the prefix', () => {
    const page = { host: 'blog.example.com', pathname: '/posts/hello world' };
    const key = deriveDocumentKey(page, annotationsKeyPrefix);
    expect(key).toBe(
      'annotations-blog.example.com-posts-hello-world' +
        '-' +
        hash32('blog.example.com/posts/hello world'),
    );
    expect(isValidDocumentKey(key)).toBe(true);
    expect(key.slice(12)).toBe(
      deriveDocumentKey(page, presenceKeyPrefix).slice(9),
    );
  });

  it('still fits 120 characters for a long path', () => {
    const page = { host: 'example.com', pathname: '/' + 'a'.repeat(300) };
    const key = deriveDocumentKey(page, annotationsKeyPrefix);
    expect(key.length).toBe(documentKeyMax);
    expect(key.startsWith('annotations-example.com-aaa')).toBe(true);
  });
});
