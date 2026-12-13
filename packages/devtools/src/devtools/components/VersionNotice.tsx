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
import { compareVersions, normalizeVersion } from '../version';
import { WarningIcon } from '../icons';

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
  return (compareVersions(sdkVersion, extensionVersion) ?? 0) > 0;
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
