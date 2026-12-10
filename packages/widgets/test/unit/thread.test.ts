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
  });

  it('caps the body', () => {
    expect([...cleanBody('x'.repeat(bodyMax + 50))!].length).toBe(bodyMax);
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

  it('skips malformed entries', () => {
    const views = readComments({
      comments: [
        { id: 'ok', body: 'fine', author: { id: 'a', name: '' } },
        { body: 'no id' },
        null,
        { id: 'no-body' },
      ],
    } as any);
    expect(views.map((v) => v.id)).toEqual(['ok']);
    expect(views[0].createdAt).toBe(0);
  });
});
