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

import type { MouseEvent, ReactNode } from 'react';
import { ExternalLinkIcon } from '../icons';

/**
 * `SetupGuideURL` is the Devtools page of the Yorkie docs.
 */
export const SetupGuideURL = 'https://yorkie.dev/docs/tools/devtools';

/**
 * `ReportIssueURL` opens a new issue on the SDK repository, where the
 * extension lives.
 */
export const ReportIssueURL =
  'https://github.com/yorkie-team/yorkie-js-sdk/issues/new';

/**
 * `ExternalLink` opens a page in a new browser tab.
 *
 * NOTE(hackerwins): Extension pages open links through `chrome.tabs.create`
 * so the tab opens next to the inspected one. Outside an extension, such as
 * in tests or the screenshot harness, the plain `target=_blank` link works.
 */
export function ExternalLink({
  href,
  children,
  className,
}: {
  href: string;
  children: ReactNode;
  className?: string;
}) {
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.tabs?.create) return;
      event.preventDefault();
      chrome.tabs.create({ url: href });
    } catch {
      // Fall back to the browser's own handling of the link.
    }
  };

  return (
    <a
      className={className ? `external-link ${className}` : 'external-link'}
      href={href}
      target="_blank"
      rel="noreferrer"
      onClick={onClick}
    >
      {children}
      <ExternalLinkIcon aria-hidden="true" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
