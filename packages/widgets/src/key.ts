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

const keyPrefix = 'comments-';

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
 * `deriveDocumentKey` is the thread key for a page: `comments-` plus host and
 * path, with characters outside `[a-zA-Z0-9-._~]` replaced by `-` and trailing
 * `-` trimmed. Query strings and hashes are ignored, so one page has one
 * thread. A key over 120 characters is cut and ends with a hash of the full
 * host and path, so long paths stay unique.
 */
export function deriveDocumentKey(location: {
  host: string;
  pathname: string;
}): string {
  const raw = location.host + location.pathname;
  const key = (keyPrefix + raw.replace(/[^a-zA-Z0-9\-._~]/g, '-')).replace(
    /-+$/,
    '',
  );
  if (key.length <= documentKeyMax) return key;
  const suffix = '-' + hash32(raw);
  return (
    key.slice(0, documentKeyMax - suffix.length).replace(/-+$/, '') + suffix
  );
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
 * separator, so dots become `-` to keep one flat channel per thread.
 */
export function channelKeyFor(documentKey: string): string {
  return 'readers-' + documentKey.replace(/\./g, '-');
}
