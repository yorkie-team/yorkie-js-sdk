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

import classNames from 'classnames';
import { memo, useMemo, useState } from 'react';

import { Code } from './Code';
import type { Devtools, CRDTTreeNodeIDStruct } from '@yorkie-js/sdk';
import { stringifyValue } from '../stringify';
import { DetailMaxLines, GraphMaxNodes, limitLines } from './document/model';

export type FlatTreeNodeInfo = Devtools.TreeNodeInfo & {
  depth: number;
  childIndex: number;
};

/**
 * Convert a CRDTTreeNodeIDStruct into a readable identifier string.
 *
 * @param id - CRDTTreeNodeIDStruct with creation metadata and offset.
 * @returns A string formatted as `${lamport}:${actorID.slice(-2)}:${delimiter}/${offset}`.
 */
const nodeIDToString = (id: CRDTTreeNodeIDStruct) => {
  const {
    createdAt: { actorID, lamport, delimiter },
    offset,
  } = id;
  return `${lamport}:${actorID.slice(-2)}:${delimiter}/${offset}`;
};

/**
 * Render one tree node with depth-based styling and tooltip info.
 *
 * @param props.node - FlatTreeNodeInfo including type, value, id, depth, childIndex, etc.
 */
function TreeNode({ node }: { node: FlatTreeNodeInfo }) {
  // NOTE(chacha912): The 'depth' variable is used for styling purposes.
  // For 'text' nodes, when they are not the first child node, 'depth' is
  // set to 0 to ensure they are displayed on the same line.
  const depth =
    node.type === 'text'
      ? node.childIndex === 0
        ? node.depth
        : 0
      : node.depth;

  return (
    <div
      className={classNames(
        'tree-node',
        node.type === 'text' && 'text',
        node.isRemoved && 'removed',
      )}
      style={{ '--depth': depth } as any}
    >
      <span className="node-item">
        <span>{node.type === 'text' ? node.value : node.type}</span>
        <span
          className="timeticket"
          title="Timeticket (lamport:actor:delimiter)"
        >
          {node.id}
        </span>
      </span>
      <div className="node-tooltip">
        <div>
          <span className="title">index: </span>
          <span className="desc">{node.index}</span>
        </div>
        <div>
          <span className="title">path: </span>
          <span className="desc">{stringifyValue(node.path)}</span>
        </div>
        <div>
          <span className="title">pos: </span>
          <span className="desc">
            {node.pos &&
              `[${nodeIDToString(node.pos.parentID)},
            ${nodeIDToString(node.pos.leftSiblingID)}]`}
          </span>
        </div>
        <div>
          <span className="title">size: </span>
          <span className="desc">{node.size}</span>
        </div>
        {node.type !== 'text' && (
          <div>
            <span className="title">attrs: </span>
            <span className="desc">{stringifyValue(node.attributes)}</span>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * `flattenTree` lists the nodes of a tree in document order with their
 * depth and index among siblings.
 */
export function flattenTree(
  tree: Devtools.TreeNodeInfo | undefined,
): Array<FlatTreeNodeInfo> {
  const out: Array<FlatTreeNodeInfo> = [];
  const walk = (node: Devtools.TreeNodeInfo, depth: number, i: number) => {
    out.push({ ...node, depth, childIndex: i });
    (node.children || []).forEach((child, j) => walk(child, depth + 1, j));
  };
  if (tree) walk(tree, 0, 0);
  return out;
}

/**
 * `CapNotice` says how much of a long view is shown and offers the rest.
 */
function CapNotice({
  shown,
  total,
  unit,
  onShowAll,
}: {
  shown: number;
  total: number;
  unit: string;
  onShowAll: () => void;
}) {
  return (
    <div className="detail-cap">
      <span>
        Showing {shown.toLocaleString('en-US')} of{' '}
        {total.toLocaleString('en-US')} {unit}
      </span>
      <button type="button" className="text-btn" onClick={onShowAll}>
        Show all
      </button>
    </div>
  );
}

/**
 * Render the flattened tree, at most `GraphMaxNodes` nodes until "Show all".
 *
 * NOTE(hackerwins): A 5,000-node Tree used to put ~92k DOM nodes in Detail on
 * every document change. Detail now re-renders only when the Tree itself
 * changed (Document compares a version key), and the cap bounds the rest.
 *
 * @param props.nodes - The flattened nodes, removed ones already filtered.
 */
export const TreeGraph = memo(function TreeGraph({
  nodes,
}: {
  nodes: Array<FlatTreeNodeInfo>;
}) {
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? nodes : nodes.slice(0, GraphMaxNodes);
  return (
    <div className="tree-graph">
      {shown.map((node) => (
        <TreeNode key={node.id} node={node} />
      ))}
      {shown.length < nodes.length && (
        <CapNotice
          shown={shown.length}
          total={nodes.length}
          unit="nodes"
          onShowAll={() => setShowAll(true)}
        />
      )}
    </div>
  );
});

/**
 * Display a JSON string in a syntax‑highlighted code block with line numbers,
 * at most `DetailMaxLines` lines until "Show all".
 *
 * @param props.json - The JSON text to render.
 */
export const JSONDetail = memo(function JSONDetail({ json }: { json: string }) {
  const [showAll, setShowAll] = useState(false);
  const limited = useMemo(
    () => limitLines(json ?? '', showAll ? Infinity : DetailMaxLines),
    [json, showAll],
  );
  return (
    <div className="json-detail">
      <Code code={limited.text} language="json" withLineNumbers />
      {limited.shown < limited.total && (
        <CapNotice
          shown={limited.shown}
          total={limited.total}
          unit="lines"
          onShowAll={() => setShowAll(true)}
        />
      )}
    </div>
  );
});
