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
import pkg from '../package.json';

/*
 * The part of `@yorkie-js/sdk` the widget uses, loaded on demand so the entry
 * file can render the shell without it. Deep imports skip the SDK's index,
 * which pulls in devtools and registers a global.
 */
export { Client } from '@yorkie-js/sdk/src/client/client';
export { Channel } from '@yorkie-js/sdk/src/channel/channel';
export {
  Document,
  DocEventType,
  DocSyncStatus,
  StreamConnectionStatus,
} from '@yorkie-js/sdk/src/document/document';
export { Counter } from '@yorkie-js/sdk/src/document/json/counter';

/**
 * `userAgent` identifies the widget to the server.
 */
export const userAgent = `${pkg.name}/${pkg.version}`;
