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
import { YorkieAnnotations } from './annotations';
import { YorkieComments } from './element';
import { YorkieCounter } from './counter';
import { YorkiePresence } from './presence';

export { YorkieAnnotations } from './annotations';
export { YorkieComments, defaultRpcAddr } from './element';
export { YorkieCounter } from './counter';
export { YorkiePresence } from './presence';
export { deriveDocumentKey, isValidDocumentKey } from './key';

declare global {
  interface HTMLElementTagNameMap {
    'yorkie-comments': YorkieComments;
    'yorkie-counter': YorkieCounter;
    'yorkie-presence': YorkiePresence;
    'yorkie-annotations': YorkieAnnotations;
  }
}

if (
  typeof customElements !== 'undefined' &&
  !customElements.get('yorkie-comments')
) {
  customElements.define('yorkie-comments', YorkieComments);
}
if (
  typeof customElements !== 'undefined' &&
  !customElements.get('yorkie-counter')
) {
  customElements.define('yorkie-counter', YorkieCounter);
}
if (
  typeof customElements !== 'undefined' &&
  !customElements.get('yorkie-presence')
) {
  customElements.define('yorkie-presence', YorkiePresence);
}
if (
  typeof customElements !== 'undefined' &&
  !customElements.get('yorkie-annotations')
) {
  customElements.define('yorkie-annotations', YorkieAnnotations);
}
