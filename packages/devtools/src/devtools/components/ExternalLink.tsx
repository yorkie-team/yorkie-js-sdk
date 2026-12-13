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

type TabsAPI = {
  create?: (props: { url: string }) => Promise<unknown> | void;
};

/**
 * `openExternal` opens `href` in a new tab through `tabs.create` and reports
 * whether it took over the click. When `tabs.create` is missing it returns
 * false and leaves the click to the browser.
 *
 * NOTE(hackerwins): The click's native navigation is already cancelled when
 * `tabs.create` runs, so a throw or a rejection, e.g. "No current window"
 * with only incognito windows open, falls back to `openWindow`. Otherwise
 * the link would do nothing.
 */
export function openExternal(
  href: string,
  tabs: TabsAPI | undefined,
  openWindow: (url: string) => void,
): boolean {
  if (!tabs || typeof tabs.create !== 'function') return false;
  const fallback = () => openWindow(href);
  try {
    const pending = tabs.create({ url: href });
    if (pending && typeof pending.catch === 'function') {
      pending.catch(fallback);
    }
  } catch {
    fallback();
  }
  return true;
}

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
    const tabs =
      typeof chrome === 'undefined' ? undefined : (chrome.tabs as TabsAPI);
    if (!tabs || typeof tabs.create !== 'function') return;
    event.preventDefault();
    openExternal(href, tabs, (url) => {
      window.open(url, '_blank', 'noopener,noreferrer');
    });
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
