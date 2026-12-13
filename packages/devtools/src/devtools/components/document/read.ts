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

import type { Devtools } from '@yorkie-js/sdk';
import { stringifyValue } from '../../stringify';
import { findElement, isContainer, toPlainJSON, versionKey } from './model';
import type { JSONElement } from './model';

/** `PathReader` is the part of a document `readDetail` reads. */
export type PathReader = {
  getValueByPath(path: string): unknown;
};

export type DetailRead = {
  /** The element at the path now; its type may differ from the selection's. */
  element: JSONElement;
  json: string;
  key: string;
  /** Builds the Tree graph; undefined unless the element is a Tree. */
  graph: (() => Devtools.TreeNodeInfo) | undefined;
};

/**
 * `readDetail` reads what Detail shows for the element at `path` in the
 * snapshot `root` of `doc`, or undefined when the element is gone.
 * Containers show their plain JSON.
 */
export function readDetail(
  doc: PathReader,
  root: JSONElement | undefined,
  path: string,
): DetailRead | undefined {
  const element = findElement(root, path);
  if (!element) return undefined;
  const value = isContainer(element) ? toPlainJSON(element) : element.value;
  const json = stringifyValue(value, 2) ?? 'undefined';
  // NOTE(hackerwins): The key leads with the element's type and `createdAt`,
  // so a replacement with equal content, e.g. a new Tree with new node IDs,
  // still invalidates what Detail cached for the old element.
  let key = `${element.type}:${element.createdAt}:${versionKey(json)}`;
  let graph: DetailRead['graph'];
  if (element.type === 'YORKIE_TREE') {
    // NOTE(hackerwins): The type comes from the snapshot, not the selection,
    // so a path that changed type never reaches a missing method. A Tree is
    // an object, so `getValueByPath` is safe here.
    const tree = doc.getValueByPath(path) as
      | {
          getNodeSize?: () => number;
          toJSInfoForTest?: () => Devtools.TreeNodeInfo;
        }
      | undefined;
    if (tree && typeof tree.toJSInfoForTest === 'function') {
      // NOTE(hackerwins): The graph shows tombstones the JSON hides, so the
      // key also counts every CRDT node, removed ones included. An edit that
      // leaves the same content, or a purge of tombstones, changes it.
      if (typeof tree.getNodeSize === 'function') {
        key += `:${tree.getNodeSize()}`;
      }
      graph = () => tree.toJSInfoForTest!();
    }
  }
  return { element, json, key, graph };
}
