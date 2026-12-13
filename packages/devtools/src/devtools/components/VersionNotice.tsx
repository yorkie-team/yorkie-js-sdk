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

/**
 * `normalizeVersion` drops surrounding spaces and a leading `v`, so `v0.7.32`
 * and `0.7.32` read as the same release.
 */
const normalizeVersion = (version: string): string =>
  version.trim().replace(/^v/i, '');

/**
 * `isVersionMismatch` tells whether the SDK on the page and the extension come
 * from different releases. A version that is missing or empty on either side
 * is not a mismatch: older SDKs do not announce theirs.
 */
export function isVersionMismatch(
  sdkVersion: string | undefined,
  extensionVersion: string | undefined,
): boolean {
  if (typeof sdkVersion !== 'string' || typeof extensionVersion !== 'string') {
    return false;
  }
  const sdk = normalizeVersion(sdkVersion);
  const extension = normalizeVersion(extensionVersion);
  if (!sdk || !extension) return false;
  return sdk !== extension;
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
 * `VersionNotice` shows a non-blocking notice when the page runs a release of
 * `@yorkie-js/sdk` other than the one this extension was built with, since the
 * message protocol between them may differ.
 *
 * @returns The notice, or `null` when the versions match or are unknown.
 */
export function VersionNotice() {
  const sdkVersion = useSDKVersion();
  const extensionVersion = getExtensionVersion();
  if (!isVersionMismatch(sdkVersion, extensionVersion)) return null;

  return (
    <div className="devtools-version-notice" role="status">
      This page runs @yorkie-js/sdk v{normalizeVersion(sdkVersion)}; Devtools is
      v{normalizeVersion(extensionVersion)}. Keep both on the same release.
    </div>
  );
}
