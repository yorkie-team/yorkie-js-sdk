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
import type { JSONArray, JSONObject } from '@yorkie-js/sdk';

export const bodyMax = 2000;
export const reactionEmojis = ['👍', '🎉', '❤️', '👀'] as const;
export type ReactionEmoji = (typeof reactionEmojis)[number];

/**
 * `CommentData` is one comment as stored in the thread document. `createdAt`
 * is epoch milliseconds on the author's clock; it exceeds int32, so it is
 * written as a bigint and stored as a Yorkie Long.
 */
export type CommentData = {
  id: string;
  author: { id: string; name: string };
  body: string;
  createdAt: number | bigint;
  reactions: Record<string, Record<string, true>>;
};

/**
 * `CommentsRoot` is the root of a thread document.
 */
export type CommentsRoot = { comments: JSONArray<CommentData> };

/**
 * `CommentView` is a comment as the list renders it for one viewer.
 */
export type CommentView = {
  id: string;
  authorId: string;
  authorName: string;
  body: string;
  createdAt: number;
  reactions: Array<{ emoji: ReactionEmoji; count: number; mine: boolean }>;
};

// Control characters except tab and line feed, zero-width space, direction
// marks, line and paragraph separators, bidi controls, and the BOM.
const unsafe =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;

/**
 * `cleanBody` normalizes line breaks, strips unsafe characters, collapses
 * runs of blank lines and cuts the body to `bodyMax` code points. It returns
 * undefined when nothing is left to post.
 */
export function cleanBody(raw: string): string | undefined {
  const text = raw
    .replace(/\r\n?/g, '\n')
    .replace(unsafe, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const cut = [...text].slice(0, bodyMax).join('').trim();
  return cut ? cut : undefined;
}

/**
 * `emptyReactions` makes one empty map per emoji up front. If the first
 * reaction created `reactions[emoji]`, two visitors reacting at once would
 * each set the key, and the later write would drop the earlier reaction.
 */
export function emptyReactions(): Record<string, Record<string, true>> {
  const reactions: Record<string, Record<string, true>> = {};
  for (const emoji of reactionEmojis) reactions[emoji] = {};
  return reactions;
}

/**
 * `addComment` appends a comment; the list shows newest first. The first
 * comment creates the array, so a visitor who only reads never writes.
 */
export function addComment(
  root: CommentsRoot,
  comment: {
    id: string;
    author: { id: string; name: string };
    body: string;
    createdAt: number;
  },
): void {
  if (!root.comments) {
    (root as { comments: Array<CommentData> }).comments = [];
  }
  root.comments.push({
    id: comment.id,
    author: { id: comment.author.id, name: comment.author.name },
    body: comment.body,
    createdAt: BigInt(Math.floor(comment.createdAt)),
    reactions: emptyReactions(),
  });
}

/**
 * `removeComment` deletes the comment if `authorId` wrote it. It reports
 * whether anything was removed.
 */
export function removeComment(
  root: CommentsRoot,
  commentId: string,
  authorId: string,
): boolean {
  if (!root.comments) return false;
  for (let i = 0; i < root.comments.length; i++) {
    const comment = root.comments[i];
    if (comment?.id === commentId && comment.author?.id === authorId) {
      root.comments.splice(i, 1);
      return true;
    }
  }
  return false;
}

/**
 * `toggleReaction` adds or removes `authorId`'s `emoji` on a comment.
 */
export function toggleReaction(
  root: CommentsRoot,
  commentId: string,
  emoji: ReactionEmoji,
  authorId: string,
): void {
  const comment = root.comments?.find((c) => c?.id === commentId);
  if (!comment) return;
  if (!isRecord(comment.reactions)) {
    comment.reactions = emptyReactions();
  }
  let people = comment.reactions[emoji] as
    | JSONObject<Record<string, true>>
    | undefined;
  if (!isRecord(people)) {
    comment.reactions[emoji] = {};
    people = comment.reactions[emoji] as JSONObject<Record<string, true>>;
  }
  if (people[authorId]) {
    delete people[authorId];
  } else {
    people[authorId] = true;
  }
}

/**
 * `readComments` turns the root into views, newest first. Malformed entries
 * (written by another client version or by hand) are skipped.
 */
export function readComments(
  root: Partial<CommentsRoot> | undefined,
  viewerId?: string,
): Array<CommentView> {
  const views: Array<CommentView> = [];
  const list = root?.comments;
  if (!list) return views;
  for (const comment of list as Iterable<CommentData>) {
    if (!isRecord(comment) || typeof comment.id !== 'string') continue;
    if (typeof comment.body !== 'string') continue;
    const author = isRecord(comment.author) ? comment.author : undefined;
    const reactions = isRecord(comment.reactions) ? comment.reactions : {};
    views.push({
      id: comment.id,
      authorId: typeof author?.id === 'string' ? author.id : '',
      authorName:
        typeof author?.name === 'string' && author.name ? author.name : '',
      body: comment.body,
      createdAt: toMillis(comment.createdAt),
      reactions: reactionEmojis.map((emoji) => {
        const people = isRecord(reactions[emoji]) ? reactions[emoji] : {};
        const ids = Object.keys(people);
        return {
          emoji,
          count: ids.length,
          mine: !!viewerId && ids.includes(viewerId),
        };
      }),
    });
  }
  return views.reverse();
}

/**
 * `toMillis` reads a stored time (a Long comes back as a bigint).
 */
function toMillis(value: unknown): number {
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return 0;
}

/**
 * `isRecord` reports whether a value is an object (or a Yorkie proxy of one).
 */
function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null;
}
