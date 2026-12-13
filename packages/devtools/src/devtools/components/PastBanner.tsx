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

import { useTimeline } from '../contexts/Timeline';
import { usePanes } from '../contexts/Panes';
import { useRecordingControl } from '../contexts/YorkieSource';
import { pastBannerText } from '../shell';
import { InfoIcon } from '../icons';

/**
 * `PastBanner` warns that the panes below History show a past change rather
 * than the live document, and offers the way back.
 *
 * @returns The banner, or `null` while the panes are live or History is open.
 */
export function PastBanner() {
  const { selectedIndex, total, isLive, goLive } = useTimeline();
  const { historyOpen } = usePanes();
  const { isImported } = useRecordingControl();
  const text = pastBannerText(selectedIndex ?? undefined, total, isLive);
  // NOTE(hackerwins): An open History toolbar already says which change is
  // shown and offers "Back to live". The banner is for a collapsed History,
  // where nothing else tells the user the panes below are not live.
  if (!text || historyOpen) return null;

  return (
    <div className="banner banner--info banner--wrap devtools-past-banner">
      <span className="banner-icon" aria-hidden="true">
        <InfoIcon />
      </span>
      <span className="banner-text" role="status">
        {text}
      </span>
      <span className="banner-action">
        <button type="button" className="text-btn" onClick={goLive}>
          {isImported ? 'Back to latest' : 'Back to live'}
        </button>
      </span>
    </div>
  );
}
