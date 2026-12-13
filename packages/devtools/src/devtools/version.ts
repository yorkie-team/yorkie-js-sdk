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
 * `normalizeVersion` drops surrounding spaces and a leading `v`, so `v0.7.32`
 * and `0.7.32` read as the same release.
 */
export const normalizeVersion = (version: string): string =>
  version.trim().replace(/^v/i, '');

/**
 * `ParsedVersion` is `major.minor.patch` plus whether a pre-release suffix
 * (`-rc.1`) follows it.
 */
type ParsedVersion = { core: [number, number, number]; prerelease: boolean };

/**
 * `MaxVersionLength` bounds the version strings `parseVersion` reads.
 *
 * NOTE(hackerwins): The version arrives from the inspected page, which can
 * post anything. No real release is anywhere near this long, so a longer
 * string is treated as malformed rather than matched.
 */
const MaxVersionLength = 64;

/**
 * `parseVersion` reads `major.minor.patch[-pre][+build]`, or returns
 * `undefined` for anything else, including strings longer than
 * `MaxVersionLength`.
 */
function parseVersion(version: string): ParsedVersion | undefined {
  if (version.length > MaxVersionLength) return undefined;
  const match =
    /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.exec(
      normalizeVersion(version),
    );
  if (!match) return undefined;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] !== undefined,
  };
}

/**
 * `compareVersions` orders two release versions: negative when `a` is lower,
 * positive when it is higher, `0` when they are the same release. A
 * pre-release (`0.7.32-rc.1`) counts as lower than its release. It returns
 * `undefined` when either side is missing or unparsable.
 */
export function compareVersions(
  a: string | undefined,
  b: string | undefined,
): number | undefined {
  if (typeof a !== 'string' || typeof b !== 'string') return undefined;
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return undefined;
  for (let i = 0; i < 3; i++) {
    if (left.core[i] !== right.core[i]) return left.core[i] - right.core[i];
  }
  return Number(right.prerelease) - Number(left.prerelease);
}
