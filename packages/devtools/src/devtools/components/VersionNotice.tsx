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

import { useSDKVersion } from '../contexts/YorkieSource';
import { WarningIcon } from '../icons';

/**
 * `normalizeVersion` drops surrounding spaces and a leading `v`, so `v0.7.32`
 * and `0.7.32` read as the same release.
 */
const normalizeVersion = (version: string): string =>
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
 * `isSDKNewer` tells whether the SDK on the page is a later release than the
 * extension. Only that direction is worth a notice: the Web Store updates the
 * extension on its own while apps pin the SDK, so an older SDK is the usual
 * case. A pre-release (`0.7.32-rc.1`) counts as lower than its release. A
 * version that is missing or unparsable on either side is no notice: older
 * SDKs do not announce theirs.
 */
export function isSDKNewer(
  sdkVersion: string | undefined,
  extensionVersion: string | undefined,
): boolean {
  if (typeof sdkVersion !== 'string' || typeof extensionVersion !== 'string') {
    return false;
  }
  const sdk = parseVersion(sdkVersion);
  const extension = parseVersion(extensionVersion);
  if (!sdk || !extension) return false;
  for (let i = 0; i < 3; i++) {
    if (sdk.core[i] !== extension.core[i]) {
      return sdk.core[i] > extension.core[i];
    }
  }
  return !sdk.prerelease && extension.prerelease;
}

/**
 * `getExtensionVersion` reads the version of the extension from its manifest.
 *
 * NOTE(hackerwins): `getManifest` is missing when the panel runs outside an
 * extension page, such as in tests or a screenshot harness.
 */
export function getExtensionVersion(): string | undefined {
  try {
    if (typeof chrome === 'undefined') return undefined;
    return chrome.runtime?.getManifest?.()?.version;
  } catch {
    return undefined;
  }
}

/**
 * `VersionNotice` shows a non-blocking notice when the page runs a newer
 * release of `@yorkie-js/sdk` than this extension, since the newer SDK may
 * send messages the panel does not read yet.
 *
 * @returns The notice, or `null` when the SDK is not newer or a version is
 * unknown.
 */
export function VersionNotice() {
  const sdkVersion = useSDKVersion();
  const extensionVersion = getExtensionVersion();
  if (!isSDKNewer(sdkVersion, extensionVersion)) return null;

  // NOTE(hackerwins): The next step sits outside the status text so the
  // announcement stays the one sentence that says what is wrong.
  return (
    <div className="banner banner--warn banner--wrap devtools-version-notice">
      <span className="banner-icon" aria-hidden="true">
        <WarningIcon />
      </span>
      <span className="banner-text">
        <span role="status">
          This page runs @yorkie-js/sdk v{normalizeVersion(sdkVersion)}, newer
          than Devtools v{normalizeVersion(extensionVersion)}. Some views may be
          incomplete until Devtools updates.
        </span>{' '}
        Update Devtools from chrome://extensions, or it updates on its own
        within a day.
      </span>
    </div>
  );
}
