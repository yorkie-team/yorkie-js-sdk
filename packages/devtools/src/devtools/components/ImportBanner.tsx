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

import { useRecordingControl } from '../contexts/YorkieSource';
import { importBannerText } from '../recording';
import type { ImportedRecordingInfo } from '../recording';
import { InfoIcon } from '../icons';

/**
 * `ImportBanner` says that the panes show a file rather than the page, and
 * offers the way back to the page.
 *
 * @returns The banner, or `null` while the panes show the page.
 */
export function ImportBanner({ info }: { info?: ImportedRecordingInfo }) {
  const { isImported, importedFrom, leaveImport } = useRecordingControl();
  if (!isImported) return null;

  // NOTE(hackerwins): `info` comes from the menu that opened the file. The
  // source can switch to an import without it, so the file name alone is
  // the fallback.
  const text = info
    ? importBannerText(info)
    : `Viewing an imported recording${importedFrom ? `: ${importedFrom}` : ''}. The page's live document is paused here.`;

  return (
    <div className="banner banner--info banner--wrap devtools-import-banner">
      <span className="banner-icon" aria-hidden="true">
        <InfoIcon />
      </span>
      <span className="banner-text" role="status">
        {text}
      </span>
      <span className="banner-action">
        <button type="button" className="text-btn" onClick={leaveImport}>
          Return to live page
        </button>
      </span>
    </div>
  );
}
