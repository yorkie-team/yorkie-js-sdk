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

import { useEffect, useRef, useState } from 'react';
import { CopyIcon } from '../icons';
import { ExternalLink, SetupGuideURL } from './ExternalLink';

/**
 * `SDKSnippet` and `ReactSnippet` are the two ways to opt a document in.
 */
export const SDKSnippet = 'new yorkie.Document(key, { enableDevtools: true })';
export const ReactSnippet = '<DocumentProvider docKey={key} enableDevtools>';

/**
 * `CopiedDuration` is how long, in milliseconds, a copy button says "Copied".
 */
const CopiedDuration = 1500;

/**
 * `Snippet` shows one line of code with a button that copies it.
 */
function Snippet({ code, label }: { code: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), CopiedDuration);
    } catch {
      // NOTE(hackerwins): DevTools can deny clipboard access to extension
      // panels. The code stays selectable, so the button just does nothing.
    }
  };

  return (
    <div className="empty-snippet">
      <code className="empty-snippet-code">{code}</code>
      <button
        type="button"
        className="text-btn"
        aria-label={copied ? `Copied ${label}` : `Copy ${label}`}
        onClick={copy}
      >
        <CopyIcon aria-hidden="true" />
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

/**
 * `reloadInspectedPage` reloads the page DevTools is inspecting.
 */
function reloadInspectedPage() {
  chrome.tabs.reload(chrome.devtools.inspectedWindow.tabId);
}

/**
 * `EmptyState` is shown while the page has no document with Devtools enabled.
 * It walks through the code change that opts a document in, then the reload.
 */
export function EmptyState() {
  return (
    <div className="yorkie-devtools-empty">
      <h1 className="sr-only">Yorkie Devtools</h1>
      <div className="empty-body">
        <h2 className="empty-title">
          No Yorkie document with Devtools enabled on this page
        </h2>
        <ol className="empty-steps">
          <li>
            <p>
              Create the document with <code>enableDevtools</code>:
            </p>
            <Snippet code={SDKSnippet} label="JavaScript snippet" />
            <p className="muted">Or, with React:</p>
            <Snippet code={ReactSnippet} label="React snippet" />
          </li>
          <li>
            <p>Reload the page.</p>
            <button
              type="button"
              className="text-btn text-btn--primary"
              onClick={reloadInspectedPage}
            >
              Reload
            </button>
          </li>
          <li>
            <p>
              Devtools needs <code>@yorkie-js/sdk</code> v0.4.18 or newer.
            </p>
          </li>
        </ol>
        <p className="empty-note muted">
          Keep <code>enableDevtools</code> off in production: it records changes
          and posts document data to the page.
        </p>
        <ExternalLink href={SetupGuideURL}>Setup guide</ExternalLink>
      </div>
    </div>
  );
}
