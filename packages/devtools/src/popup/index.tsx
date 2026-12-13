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

import '../devtools/theme';
import '../devtools/panel/tokens.css';
import './popup.css';
import {
  ExternalLink,
  SetupGuideURL,
} from '../devtools/components/ExternalLink';

/**
 * `PanelTitle` is the title of the DevTools tab, as `devtools/index.tsx`
 * creates it.
 */
const PanelTitle = 'Yorkie 🐾';

/**
 * `Popup` is shown from the toolbar icon. It points to the DevTools tab and
 * to the option that makes a document show up there.
 */
function Popup() {
  document.documentElement.lang = 'en';
  return (
    <div className="popup">
      <p>
        Open DevTools (<span className="kbd">⌥⌘I</span> on macOS,{' '}
        <span className="kbd">Ctrl+Shift+I</span> elsewhere) and pick the{' '}
        <strong>{PanelTitle}</strong> tab.
      </p>
      <p className="popup-secondary">
        Nothing there? Create your document with{' '}
        <code>enableDevtools: true</code>.
      </p>
      <ExternalLink href={SetupGuideURL}>Setup guide</ExternalLink>
    </div>
  );
}

export default Popup;
