/*
 * Copyright 2024 The Yorkie Authors. All rights reserved.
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

import ReactJsonView from '@microlink/react-json-view';

// NOTE(hackerwins): react-json-view takes a base16 theme and writes each slot
// into inline styles, so CSS variables pass through and the view follows the
// panel's light or dark tokens without re-rendering.
const JSONViewTheme = {
  base00: 'transparent', // background
  base01: 'var(--surface-toolbar)', // edit and validation labels
  base02: 'var(--border)', // indent guides, null and NaN background
  base03: 'var(--text-secondary)', // unused
  base04: 'var(--text-secondary)', // object size
  base05: 'var(--text-secondary)', // undefined
  base06: 'var(--text-secondary)', // unused
  base07: 'var(--text)', // keys and braces
  base08: 'var(--text-secondary)', // NaN
  base09: 'var(--code-string)', // strings, ellipsis
  base0A: 'var(--code-keyword)', // null, regexp
  base0B: 'var(--code-number)', // floats
  base0C: 'var(--text-secondary)', // array indexes
  base0D: 'var(--text-secondary)', // expanded icon, dates, functions
  base0E: 'var(--code-keyword)', // booleans, collapsed icon
  base0F: 'var(--code-number)', // integers, copy icon
};

/**
 * Render JSON data using ReactJsonView with custom styling and options.
 *
 * @param props.src - The JSON object or array to display.
 * @returns A React element that visualizes the provided JSON.
 */
export function JSONView({ src }) {
  return (
    <ReactJsonView
      src={src}
      iconStyle="square"
      enableClipboard={false}
      displayDataTypes={false}
      displayObjectSize={false}
      quotesOnKeys={false}
      displayArrayKey={false}
      name={false}
      theme={JSONViewTheme}
    />
  );
}
