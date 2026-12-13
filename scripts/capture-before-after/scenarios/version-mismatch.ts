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

// The page's SDK announces a release newer than the extension's, the only
// case the panel shows a notice for: one minor above it.
import { buildRoadmap, onRelay } from '../roadmap';

const extension: string = window.__capture.extensionVersion;
const [major, minor] = extension.split('.').map(Number);
const newer = `${major}.${minor + 1}.0`;

buildRoadmap();
onRelay('doc::available', (m) => ({ ...m, sdkVersion: newer }));
