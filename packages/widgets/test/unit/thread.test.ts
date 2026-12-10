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
import { Document } from '@yorkie-js/sdk';
import {
  addComment,
  bodyMax,
  cleanBody,
  CommentsRoot,
  readComments,
  removeComment,
  toggleReaction,
} from '../../src/thread';

/**
 * `thread` is an empty local thread document.
 */
function thread(): Document<CommentsRoot> {
  return new Document<CommentsRoot>('widgets-unit');
}

/**
 * `post` adds a comment by `authorId`.
 */
function post(doc: Document<CommentsRoot>, id: string, authorId: string) {
  doc.update((root) =>
    addComment(root, {
      id,
      author: { id: authorId, name: authorId },
      body: `body of ${id}`,
      createdAt: 1765375320000 + Number(id.replace(/\D/g, '') || 0),
    }),
  );
}

describe('cleanBody', () => {
  it('trims, keeps single blank lines and drops unsafe characters', () => {
    expect(cleanBody('  hi\r\n\r\n\r\nthere\u200b  ')).toBe('hi\n\nthere');
    expect(cleanBody(' \n\t ')).toBeUndefined();
    expect(cleanBody('a\u061cb\u2060c\u2064')).toBe('abc');
  });

  it('caps combining marks so a body cannot paint over the page', () => {
    expect(cleanBody('a' + '\u0301'.repeat(1999))).toBe(
      'a' + '\u0301'.repeat(4),
    );
    // Vietnamese in NFD keeps both marks.
    expect(cleanBody('Vie\u0323\u0302t')).toBe('Vie\u0323\u0302t');
  });

  it('caps the body', () => {
    expect([...cleanBody('x'.repeat(bodyMax + 50))!].length).toBe(bodyMax);
  });

  it('reads only the head of an oversized stored body', () => {
    expect(cleanBody(' '.repeat(bodyMax * 4) + 'tail')).toBeUndefined();
    // The cut lands inside a surrogate pair; the lone half is dropped.
    expect(cleanBody(' '.repeat(bodyMax * 4 - 1) + '😀')).toBeUndefined();
  });
});

describe('thread model', () => {
  it('lists comments newest first with epoch-ms times', () => {
    const doc = thread();
    post(doc, 'c1', 'ana');
    post(doc, 'c2', 'jkim');
    const views = readComments(doc.getRoot());
    expect(views.map((v) => v.id)).toEqual(['c2', 'c1']);
    expect(views[0].createdAt).toBe(1765375320002);
    expect(views[0].authorName).toBe('jkim');
    expect(views[0].reactions.map((r) => r.count)).toEqual([0, 0, 0, 0]);
  });

  it('counts reactions per visitor and marks the viewer’s own', () => {
    const doc = thread();
    post(doc, 'c1', 'ana');
    doc.update((root) => toggleReaction(root, 'c1', '👍', 'ana'));
    doc.update((root) => toggleReaction(root, 'c1', '👍', 'jkim'));
    doc.update((root) => toggleReaction(root, 'c1', '👀', 'jkim'));
    let [view] = readComments(doc.getRoot(), 'jkim');
    expect(view.reactions).toEqual([
      { emoji: '👍', count: 2, mine: true },
      { emoji: '🎉', count: 0, mine: false },
      { emoji: '❤️', count: 0, mine: false },
      { emoji: '👀', count: 1, mine: true },
    ]);

    doc.update((root) => toggleReaction(root, 'c1', '👍', 'jkim'));
    [view] = readComments(doc.getRoot(), 'jkim');
    expect(view.reactions[0]).toEqual({ emoji: '👍', count: 1, mine: false });
  });

  it('deletes only the author’s own comment, with no tombstone', () => {
    const doc = thread();
    post(doc, 'c1', 'ana');
    post(doc, 'c2', 'jkim');
    let removed = false;
    doc.update((root) => {
      removed = removeComment(root, 'c1', 'jkim');
    });
    expect(removed).toBe(false);
    doc.update((root) => {
      removed = removeComment(root, 'c1', 'ana');
    });
    expect(removed).toBe(true);
    expect(readComments(doc.getRoot()).map((v) => v.id)).toEqual(['c2']);
  });

  it('stores each comment under its own root key', () => {
    const doc = thread();
    post(doc, 'c1', 'ana');
    expect(Object.keys(doc.getRoot())).toEqual(['c_c1']);
    let added = true;
    doc.update((root) => {
      added = addComment(root, {
        id: 'c1',
        author: { id: 'jkim', name: 'jkim' },
        body: 'reuses an id',
        createdAt: 1,
      });
    });
    expect(added).toBe(false);
    doc.update((root) => {
      added = addComment(root, {
        id: 'a.b',
        author: { id: 'jkim', name: 'jkim' },
        body: 'dot in the id',
        createdAt: 1,
      });
    });
    expect(added).toBe(false);
    expect(readComments(doc.getRoot()).map((v) => v.body)).toEqual([
      'body of c1',
    ]);
  });

  it('orders by time, then by id', () => {
    const at = (id: string, createdAt: number) => ({
      id,
      author: { id: 'a', name: 'a' },
      body: id,
      createdAt,
      reactions: {},
    });
    const views = readComments({
      c_b: at('b', 5),
      c_a: at('a', 5),
      c_c: at('c', 9),
      c_d: at('d', -1e17),
    });
    expect(views.map((v) => v.id)).toEqual(['c', 'b', 'a', 'd']);
    expect(views[3].createdAt).toBeNaN();
  });

  it('skips malformed and hostile entries without throwing', () => {
    const good = {
      id: 'ok',
      author: { id: 'a', name: 'ana' },
      body: 'fine',
      createdAt: 1,
      reactions: { '👍': { x: true }, '🎉': 'junk', '❤️': null },
    };
    const throwing = new Proxy(
      {},
      {
        get() {
          throw new Error('boom');
        },
        ownKeys: () => ['id'],
        getOwnPropertyDescriptor: () => ({
          enumerable: true,
          configurable: true,
        }),
      },
    );
    const root = {
      c_ok: good,
      comments: [good],
      c_null: null,
      c_str: 'text',
      c_arr: [1, 2],
      c_noid: { ...good, id: undefined },
      c_mismatch: { ...good, id: 'other' },
      c_noauthor: { ...good, id: 'noauthor', author: 'ana' },
      c_noname: { ...good, id: 'noname', author: { id: 'a' } },
      c_numid: { ...good, id: 'numid', author: { id: 7, name: 'x' } },
      c_nobody: { ...good, id: 'nobody', body: 42 },
      c_blank: { ...good, id: 'blank', body: ' \u200b\n ' },
      c_notime: { ...good, id: 'notime', createdAt: '2026-12-10' },
      'c_a.b': { ...good, id: 'a.b' },
      c_throws: throwing,
    };
    let views: ReturnType<typeof readComments> = [];
    expect(() => {
      views = readComments(root);
    }).not.toThrow();
    expect(views.map((v) => v.id)).toEqual(['ok']);
    expect(views[0].reactions.map((r) => r.count)).toEqual([1, 0, 0, 0]);
    for (const junk of [undefined, null, 'x', 1, [], { comments: 'x' }]) {
      expect(readComments(junk)).toEqual([]);
    }
  });

  it('caps names and bodies when reading, not only when writing', () => {
    const [view] = readComments({
      c_x: {
        id: 'x',
        author: { id: 'a', name: '\u202eevil' + 'n'.repeat(100) },
        body: 'b\u2066'.repeat(3000),
        createdAt: 10n,
        reactions: {},
      },
    });
    expect(view.authorName.startsWith('evil')).toBe(true);
    expect([...view.authorName].length).toBe(40);
    expect([...view.body].length).toBe(bodyMax);
    expect(view.body.includes('\u2066')).toBe(false);
    expect(view.createdAt).toBe(10);
  });

  it('reads out-of-range times as unknown', () => {
    const at = (createdAt: unknown) =>
      readComments({
        c_x: {
          id: 'x',
          author: { id: 'a', name: 'a' },
          body: 'b',
          createdAt,
          reactions: {},
        },
      })[0].createdAt;
    expect(at(-1e17)).toBeNaN();
    expect(at(-(10n ** 17n))).toBeNaN();
    expect(at(10n ** 400n)).toBeNaN();
    expect(at(Infinity)).toBeNaN();
    expect(at(8.64e15)).toBe(8.64e15);
  });

  it('ignores mutations on missing or malformed comments', () => {
    const doc = thread();
    post(doc, 'c1', 'ana');
    expect(() =>
      doc.update((root) => {
        toggleReaction(root, 'nope', '👍', 'ana');
        toggleReaction(root, 'a.b', '👍', 'ana');
        toggleReaction(root, 'c1', '🙃' as any, 'ana');
        toggleReaction(root, 'c1', '👍', 'x.y');
        removeComment(root, 'nope', 'ana');
        removeComment(root, '', 'ana');
      }),
    ).not.toThrow();
    const [view] = readComments(doc.getRoot());
    expect(view.reactions.map((r) => r.count)).toEqual([0, 0, 0, 0]);
  });
});
