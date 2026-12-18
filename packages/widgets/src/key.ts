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
 * `documentKeyMax` and `documentKeyMin` bound a Yorkie document key, which
 * must also match `documentKeyPattern`.
 */
export const documentKeyMin = 4;
export const documentKeyMax = 120;
export const documentKeyPattern = /^[a-zA-Z0-9\-._~]+$/;

/**
 * `commentsKeyPrefix` starts the default key of a comment thread,
 * `viewsKeyPrefix` the default key of a page's view counter,
 * `presenceKeyPrefix` the default key of a page's presence strip, and
 * `annotationsKeyPrefix` the default key of a page's notes. The keys of one
 * page differ only in the prefix.
 */
export const commentsKeyPrefix = 'comments-';
export const viewsKeyPrefix = 'views-';
export const presenceKeyPrefix = 'presence-';
export const annotationsKeyPrefix = 'annotations-';

/**
 * `hash32` is the 32-bit FNV-1a hash of `input` as 8 hex digits. It is not
 * cryptographic; it only keeps two long paths with the same prefix apart.
 */
export function hash32(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * `withHash` joins `prefix`, `body` and `-` plus `hash`, cutting `body` so the
 * result fits in `documentKeyMax` characters.
 */
function withHash(prefix: string, body: string, hash: string): string {
  const suffix = '-' + hash;
  const room = documentKeyMax - prefix.length - suffix.length;
  return prefix + body.slice(0, room).replace(/-+$/, '') + suffix;
}

/**
 * `normalizePercent` rewrites each `%XX` escape in one form (RFC 3986
 * section 6.2.2): it decodes escapes of unreserved characters and uppercases
 * the hex of the rest. `%2F` stays encoded, since a decoded `/` would change
 * the path. Malformed escapes such as `%zz` are left as they are.
 */
function normalizePercent(path: string): string {
  return path.replace(/%([0-9a-fA-F]{2})/g, (_, hex: string) => {
    const ch = String.fromCharCode(parseInt(hex, 16));
    return /[a-zA-Z0-9\-._~]/.test(ch) ? ch : '%' + hex.toUpperCase();
  });
}

/**
 * `normalizeLocation` is the host and path that name a page: the host in
 * lowercase (the port kept), and the path with percent-escapes in one form,
 * trailing slashes dropped, then a last `index.html` or `index.htm` segment
 * (in any case) and the slashes before it. The root path becomes empty.
 */
function normalizeLocation(location: {
  host: string;
  pathname: string;
}): string {
  // Slashes go first too, or `/blog/index.html/` keeps its index segment.
  const path = normalizePercent(location.pathname)
    .replace(/\/+$/, '')
    .replace(/(^|\/)index\.html?$/i, '$1')
    .replace(/\/+$/, '');
  return location.host.toLowerCase() + path;
}

/**
 * `deriveDocumentKey` is the default document key for a page: `prefix`
 * (`comments-` for the thread, `views-` for the counter, `presence-` for
 * the presence strip, `annotations-` for the notes) plus the normalized
 * host and path, with characters outside `[a-zA-Z0-9-._~]`
 * replaced by `-` and trailing `-` trimmed, then `-` and a hash of the
 * normalized host and path. Normalizing first lets URLs that reach one page
 * share a thread: the host's case, a trailing `index.html`, trailing slashes
 * and the spelling of percent-escapes do not matter. The replacement alone
 * would map `/2024/post` and `/2024-post` to one thread; the hash keeps them
 * apart, and keeps long paths unique when the key is cut to 120 characters.
 * Query strings and hashes are ignored, so one page has one thread.
 */
export function deriveDocumentKey(
  location: {
    host: string;
    pathname: string;
  },
  prefix: string = commentsKeyPrefix,
): string {
  const raw = normalizeLocation(location);
  const flat = raw.replace(/[^a-zA-Z0-9\-._~]/g, '-').replace(/-+$/, '');
  return withHash(prefix, flat, hash32(raw));
}

/**
 * `isValidDocumentKey` reports whether `key` is a key Yorkie accepts.
 */
export function isValidDocumentKey(key: string): boolean {
  return (
    key.length >= documentKeyMin &&
    key.length <= documentKeyMax &&
    documentKeyPattern.test(key)
  );
}

/**
 * `channelKeyFor` is the "reading now" channel key for a thread. A client
 * keeps one attachment per key across documents and channels, so the channel
 * cannot reuse the document key; and channel keys use `.` as a path
 * separator, so dots become `-` to keep one flat channel per thread. A hash
 * of the document key keeps `a.b` and `a-b` apart and lets a 120-character
 * document key still fit the 120-character limit.
 */
export function channelKeyFor(documentKey: string): string {
  return withHash(
    'readers-',
    documentKey.replace(/\./g, '-'),
    hash32(documentKey),
  );
}
