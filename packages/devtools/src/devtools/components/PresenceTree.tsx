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
import { useMemo } from 'react';
import { Tree as ArboristTree } from 'react-arborist';
import type { NodeRendererProps } from 'react-arborist';
import useResizeObserver from 'use-resize-observer';

import { useSelectedPresence } from '../contexts/SelectedPresence';
import type { Devtools, Json } from '@yorkie-js/sdk';
import { ChevronDownIcon, ChevronRightIcon, UserIcon } from '../icons';
import { stringifyValue } from '../stringify';
import { presenceColor, presenceName, shortClientID } from '../presence';

export type UserNode = Devtools.Client & {
  id: string;
  type: 'USER';
  /** Whether this is the client the panel inspects. */
  isSelf?: boolean;
  /** Whether this client made the change selected in History. */
  madeSelectedChange?: boolean;
};
export type PresenceJsonNode = {
  id: string;
  // NOTE(hackerwins): The owner and the key are carried apart from `id`. A
  // presence key may contain `-`, so splitting the id cannot recover them.
  clientID: string;
  key: string;
  value: Json;
  isLastChild: boolean;
  type: 'JSON';
};
export type PresenceTreeNode = UserNode | PresenceJsonNode;

// NOTE(hackerwins): These match `--row-h` and `--indent` in tokens.css.
// react-arborist positions rows itself, so the numbers live here as well.
const RowHeight = 20;
const RowIndent = 12;

/**
 * `Disclosure` draws the expand/collapse chevron of a container row. A leaf
 * row passes no `isOpen` and gets an empty slot of the same width, so keys
 * line up across siblings.
 */
const Disclosure = ({ isOpen }: { isOpen?: boolean }) => (
  <span className="tree-disclosure" aria-hidden="true">
    {isOpen === undefined ? null : isOpen ? (
      <ChevronDownIcon />
    ) : (
      <ChevronRightIcon />
    )}
  </span>
);

/**
 * `ClientRow` renders the row of one client: its color and name when the
 * presence has them, the short client ID, and who it is to the inspector.
 */
function ClientRow({
  node,
  authorLabel,
}: {
  node: UserNode;
  authorLabel: string;
}) {
  const color = presenceColor(node.presence);
  const name = presenceName(node.presence);
  const shortID = shortClientID(node.clientID);
  return (
    <>
      {color ? (
        // NOTE(hackerwins): `color` passed `presenceColor`'s pattern, so it is
        // a plain color value, never a declaration or a url().
        <span
          className="presence-chip"
          style={{ backgroundColor: color }}
          aria-hidden="true"
        />
      ) : (
        <span className="icon user" aria-hidden="true">
          <UserIcon />
        </span>
      )}
      {name && <span className="tree-key presence-name">{name}</span>}
      <span
        className={classNames('presence-id', name ? 'muted' : 'tree-key')}
        title={`Client ID ${String(node.clientID)}`}
      >
        {shortID}
      </span>
      {node.isSelf && <span className="presence-self">(you)</span>}
      {node.madeSelectedChange && (
        <span
          className="presence-author"
          title={`This client made the ${authorLabel} in History`}
        >
          {authorLabel}
        </span>
      )}
    </>
  );
}

/**
 * `presenceRenderer` returns the row renderer, closing over the copy of the
 * author marker so the rows need no context of their own.
 */
function presenceRenderer(authorLabel: string) {
  return function PresenceNodeRenderer(
    props: NodeRendererProps<PresenceTreeNode>,
  ) {
    const [selectedPresence, setSelectedPresence] = useSelectedPresence();
    const data = props.node.data;

    if (data.type === 'USER') {
      return (
        <div
          style={props.style}
          onClick={() => props.node.toggle()}
          className="tree-wrap"
        >
          <span className="tree-item presence-client">
            <Disclosure isOpen={props.node.isOpen} />
            <ClientRow node={data} authorLabel={authorLabel} />
          </span>
        </div>
      );
    }
    if (data.type === 'JSON') {
      return (
        <div
          style={props.style}
          onClick={() => {
            if (data.id === selectedPresence?.id) return;
            setSelectedPresence(data);
          }}
          className="tree-wrap"
        >
          <span
            className={classNames(
              'tree-item',
              data.isLastChild && 'last-child',
              selectedPresence?.id === data.id && 'is-selected',
            )}
          >
            <Disclosure />
            <span className="tree-key">{data.key}</span>
            <span className="tree-colon">:</span>
            <span className="tree-value">{stringifyValue(data.value)}</span>
          </span>
        </div>
      );
    }
    return null;
  };
}

/**
 * `presenceChildAccessor` returns the children of the presence node.
 */
export function presenceChildAccessor(
  node: PresenceTreeNode,
): Array<PresenceJsonNode> {
  if (node.type !== 'USER') return null;
  const presence = (node.presence ?? {}) as Record<string, Json>;
  const keys = Object.keys(presence).sort();
  return keys.map((key, i) => ({
    key,
    value: presence[key],
    id: `${node.clientID}-${key}`,
    clientID: node.clientID,
    type: 'JSON',
    isLastChild: i === keys.length - 1,
  }));
}

/**
 * `PresenceTree` renders the presences of the document.
 *
 * @param props.presences - The clients, the inspected one first.
 * @param props.selfID - The actor of the inspected client.
 * @param props.authors - The actors of the change selected in History.
 * @param props.authorLabel - How the author marker reads.
 */
export function PresenceTree({
  presences,
  selfID,
  authors,
  authorLabel = 'selected change',
}: {
  presences: Array<Devtools.Client>;
  selfID?: string;
  authors?: ReadonlySet<string>;
  authorLabel?: string;
}) {
  const { ref, width, height } = useResizeObserver();
  const data = useMemo(() => {
    const presenceNodes: Array<PresenceTreeNode> = presences.map((client) => ({
      ...client,
      id: client.clientID,
      type: 'USER',
      isSelf: selfID !== undefined && client.clientID === selfID,
      madeSelectedChange: authors?.has(client.clientID) ?? false,
    }));
    return presenceNodes;
  }, [presences, selfID, authors]);
  const renderer = useMemo(() => presenceRenderer(authorLabel), [authorLabel]);

  return (
    <div ref={ref} className="arborist-tree-container">
      <ArboristTree
        data={data}
        className="arborist-tree"
        rowClassName="arborist-tree-row"
        indent={RowIndent}
        rowHeight={RowHeight}
        height={height}
        width={width}
        childrenAccessor={presenceChildAccessor}
      >
        {renderer}
      </ArboristTree>
    </div>
  );
}
