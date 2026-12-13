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

// A stand-in for the Chrome extension APIs the devtools panel touches, so the
// panel runs as a plain page. The port plays `src/content.ts`: it relays what
// the SDK posts on this window to the panel, and what the panel sends back to
// the SDK. `capture-before-after.mjs` sets `window.__capture` before this runs.

type Listener = (...args: Array<any>) => void;

type CaptureConfig = {
  theme: 'light' | 'dark';
  extensionVersion: string;
};

type Relay = (message: any) => any;

declare global {
  interface Window {
    __capture: CaptureConfig;
    // Scenarios rewrite SDK messages on their way to the panel through these.
    __captureRelays: Array<Relay>;
    chrome: any;
  }
}

// `EventSourceSDK` in `@yorkie-js/sdk`; spelled out so this file stays free
// of a second copy of the SDK.
const sourceSDK = 'yorkie-devtools-sdk';

/**
 * `makeEvent` imitates a `chrome.events.Event`.
 */
function makeEvent() {
  const listeners: Array<Listener> = [];
  return {
    addListener: (f: Listener) => listeners.push(f),
    removeListener: (f: Listener) => {
      const i = listeners.indexOf(f);
      if (i >= 0) listeners.splice(i, 1);
    },
    fire: (...args: Array<any>) => listeners.slice().forEach((f) => f(...args)),
  };
}

/**
 * `replaceBigInts` spells a `bigint` as a string. A port serializes as JSON,
 * which refuses one; content.ts falls back the same way.
 */
function replaceBigInts(value: any): any {
  if (typeof value === 'bigint') return `${value}n`;
  if (Array.isArray(value)) return value.map(replaceBigInts);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, replaceBigInts(v)]),
    );
  }
  return value;
}

/**
 * `toJSON` copies a message the way a port does.
 */
function toJSON(message: any) {
  try {
    return JSON.parse(JSON.stringify(message));
  } catch {
    return JSON.parse(JSON.stringify(replaceBigInts(message)));
  }
}

const config = window.__capture;
window.__captureRelays = window.__captureRelays || [];

window.chrome = {
  devtools: {
    inspectedWindow: { tabId: 1 },
    panels: { themeName: config.theme === 'dark' ? 'dark' : 'default' },
  },
  runtime: {
    onConnect: makeEvent(),
    getManifest: () => ({ version: config.extensionVersion }),
  },
  tabs: {
    onUpdated: makeEvent(),
    reload: () => location.reload(),
    connect: () => {
      const onMessage = makeEvent();
      const onDisconnect = makeEvent();
      const relay = (event: MessageEvent) => {
        if (event.source !== window || event.data?.source !== sourceSDK) {
          return;
        }
        let message = toJSON(event.data);
        for (const f of window.__captureRelays) message = f(message);
        onMessage.fire(message);
      };
      window.addEventListener('message', relay);
      return {
        name: 'yorkie-devtools-panel',
        onMessage,
        onDisconnect,
        postMessage: (message: unknown) =>
          window.postMessage(toJSON(message), '*'),
        disconnect: () => window.removeEventListener('message', relay),
      };
    },
  },
};

export {};
