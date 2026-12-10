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
import type { JSONObject } from '@yorkie-js/sdk';
import { cleanName, idPattern, markRun } from './identity';

export const bodyMax = 2000;
export const reactionEmojis = ['👍', '🎉', '❤️', '👀'] as const;
export type ReactionEmoji = (typeof reactionEmojis)[number];

/**
 * `commentPrefix` starts every comment key on the document root. Each comment
 * lives under its own key, so no shared container is ever created: two first
 * comments on a new thread write different keys and both survive.
 */
export const commentPrefix = 'c_';

/**
 * `maxTime` is the largest epoch-ms magnitude a `Date` accepts. A stored
 * time beyond it reads as unknown instead of breaking `toISOString`.
 */
export const maxTime = 8.64e15;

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
 * `CommentsRoot` is the root of a thread document: one entry per comment,
 * keyed `c_<id>`.
 */
export type CommentsRoot = { [key: `c_${string}`]: CommentData };

/**
 * `CommentView` is a comment as the list renders it for one viewer.
 * `createdAt` is NaN when the stored time is missing or out of range.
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
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\u3164\ufeff\uffa0]/g;

/**
 * `cleanBody` normalizes line breaks, strips unsafe characters, collapses
 * runs of blank lines and cuts the body to `bodyMax` code points. It returns
 * undefined when nothing is left to post.
 */
export function cleanBody(raw: string): string | undefined {
  // A stored body can be any size; cut it before the regex chain so one
  // hostile comment does not cost every render. Honest input is far under
  // this (the textarea stops at `bodyMax` UTF-16 units).
  const text = raw
    .slice(0, bodyMax * 4)
    .replace(/[\ud800-\udbff]$/, '') // a pair the cut split
    .replace(/\r\n?/g, '\n')
    .replace(unsafe, '')
    .replace(markRun, '$1')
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
 * `keyOf` is the root key of a comment.
 */
function keyOf(commentId: string): `c_${string}` {
  return `${commentPrefix}${commentId}`;
}

/**
 * `entryOf` returns the stored comment for `commentId`, or undefined when
 * the id is not a valid key or the entry is not an object.
 */
function entryOf(
  root: CommentsRoot,
  commentId: string,
): JSONObject<CommentData> | undefined {
  if (typeof commentId !== 'string' || !idPattern.test(commentId)) return;
  const entry = (root as Record<string, unknown>)[keyOf(commentId)];
  return isRecord(entry) ? (entry as JSONObject<CommentData>) : undefined;
}

/**
 * `addComment` stores a comment under its own key on the root. It reports
 * whether the comment was written; an invalid id or an id already in use
 * writes nothing.
 */
export function addComment(
  root: CommentsRoot,
  comment: {
    id: string;
    author: { id: string; name: string };
    body: string;
    createdAt: number;
  },
): boolean {
  if (!idPattern.test(comment.id)) return false;
  const key = keyOf(comment.id);
  if ((root as Record<string, unknown>)[key] !== undefined) return false;
  const body = cleanBody(comment.body);
  if (!body || typeof comment.author?.id !== 'string') return false;
  const createdAt = Number.isFinite(comment.createdAt)
    ? Math.floor(comment.createdAt)
    : Date.now();
  root[key] = {
    id: comment.id,
    author: {
      id: comment.author.id,
      name: cleanName(String(comment.author.name ?? '')),
    },
    body,
    createdAt: BigInt(createdAt),
    reactions: emptyReactions(),
  };
  return true;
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
  const entry = entryOf(root, commentId);
  if (!entry) return false;
  const author = isRecord(entry.author) ? entry.author : undefined;
  if (author?.id !== authorId) return false;
  delete (root as Record<string, unknown>)[keyOf(commentId)];
  return true;
}

/**
 * `toggleReaction` adds or removes `authorId`'s `emoji` on a comment. It
 * ignores unknown emoji and missing or malformed comments.
 */
export function toggleReaction(
  root: CommentsRoot,
  commentId: string,
  emoji: ReactionEmoji,
  authorId: string,
): void {
  if (!reactionEmojis.includes(emoji) || typeof authorId !== 'string') return;
  if (!idPattern.test(authorId)) return;
  const comment = entryOf(root, commentId);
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
 * `readComments` turns the root into views, newest first (by `createdAt`,
 * then id). It never throws: any entry that is not a well-formed comment
 * (written by another client version, by hand, or by a hostile script) is
 * skipped, and names and bodies get the same caps as when they are written.
 */
export function readComments(
  root: unknown,
  viewerId?: string,
): Array<CommentView> {
  const views: Array<CommentView> = [];
  let keys: Array<string>;
  try {
    keys = isRecord(root) ? Object.keys(root) : [];
  } catch {
    return views;
  }
  for (const key of keys) {
    try {
      if (!key.startsWith(commentPrefix)) continue;
      const view = toView(
        key.slice(commentPrefix.length),
        (root as Record<string, unknown>)[key],
        viewerId,
      );
      // Ids are unique: toView requires the id to match its root key.
      if (view) views.push(view);
    } catch {
      // A proxy that throws on read is as good as malformed.
    }
  }
  const order = (t: number) => (Number.isNaN(t) ? -Infinity : t);
  return views.sort((a, b) => {
    const dt = order(b.createdAt) - order(a.createdAt);
    if (dt) return dt;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
}

/**
 * `toView` validates one stored comment and turns it into a view.
 */
function toView(
  id: string,
  comment: unknown,
  viewerId: string | undefined,
): CommentView | undefined {
  if (!idPattern.test(id) || !isRecord(comment) || comment.id !== id) return;
  const author = comment.author;
  if (!isRecord(author)) return;
  if (typeof author.id !== 'string' || typeof author.name !== 'string') return;
  if (typeof comment.body !== 'string') return;
  const at = comment.createdAt;
  if (typeof at !== 'number' && typeof at !== 'bigint') return;
  const body = cleanBody(comment.body);
  if (!body) return;
  const reactions = isRecord(comment.reactions) ? comment.reactions : {};
  return {
    id,
    authorId: author.id,
    authorName: cleanName(author.name),
    body,
    createdAt: toMillis(at),
    reactions: reactionEmojis.map((emoji) => {
      const people = isRecord(reactions[emoji]) ? reactions[emoji] : {};
      const ids = Object.keys(people);
      return {
        emoji,
        count: ids.length,
        mine: !!viewerId && ids.includes(viewerId),
      };
    }),
  };
}

/**
 * `toMillis` reads a stored time (a Long comes back as a bigint). A time a
 * `Date` cannot hold reads as NaN, which the list shows as unknown.
 */
export function toMillis(value: unknown): number {
  const n =
    typeof value === 'bigint'
      ? Number(value)
      : typeof value === 'number'
        ? value
        : NaN;
  return Number.isFinite(n) && Math.abs(n) <= maxTime ? n : NaN;
}

/**
 * `isRecord` reports whether a value is an object (or a Yorkie proxy of one).
 */
function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
