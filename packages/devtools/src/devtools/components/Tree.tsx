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
import type { MutableRefObject, ReactNode } from 'react';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Tree as ArboristTree } from 'react-arborist';
import type { NodeApi, NodeRendererProps, TreeApi } from 'react-arborist';
import useResizeObserver from 'use-resize-observer';

import { useSelectedNode } from '../contexts/SelectedNode';
import type { Devtools } from '@yorkie-js/sdk';

import {
  ArrayIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  CounterIcon,
  ObjectIcon,
  PrimitiveIcon,
  TextIcon,
  TreeIcon,
} from '../icons';
import {
  changeRelation,
  childCountLabel,
  childPath,
  collapsedState,
  forEachElement,
  highlightRanges,
  isContainer,
  matchesQuery,
  previewValue,
  rowPreview,
  shouldStartCollapsed,
} from './document/model';

export type RootTreeNode = Devtools.JSONElement & {
  id: string;
  path: string;
  isLastChild?: boolean;
};

const RootPath = '$';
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

const TypeIcon = ({ type }) => {
  switch (type) {
    case 'YORKIE_OBJECT':
      return <ObjectIcon />;
    case 'YORKIE_ARRAY':
      return <ArrayIcon />;
    case 'YORKIE_PRIMITIVE':
      return <PrimitiveIcon />;
    case 'YORKIE_TEXT':
      return <TextIcon />;
    case 'YORKIE_TREE':
      return <TreeIcon />;
    case 'YORKIE_COUNTER':
      return <CounterIcon />;
    default:
      return null;
  }
};

/**
 * `DocumentTreeContext` carries what the Document pane decides for its rows:
 * the search query, the paths the selected change touched and the actions a
 * row offers. react-arborist calls the renderer itself, so these cannot be
 * props.
 */
type DocumentTreeContextValue = {
  query: string;
  touchedPaths: ReadonlyArray<string>;
  containerPaths: ReadonlyArray<string>;
  onCopy: (what: 'path' | 'value', node: RootTreeNode) => void;
};
const DocumentTreeContext = createContext<DocumentTreeContextValue>({
  query: '',
  touchedPaths: [],
  containerPaths: [],
  onCopy: () => {},
});

const RelationTitle = {
  changed: 'Changed by the selected change',
  removed: 'Members removed by the selected change',
  contains: 'Contains a change from the selected change',
} as const;

const TimeticketTitle = 'Timeticket (lamport:actor:delimiter)';

/** `CopyPathIcon` is a link glyph for "Copy path". */
const CopyPathIcon = () => (
  <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 013.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 014.5 9l1-1"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
    />
  </svg>
);

/**
 * `Highlighted` marks every occurrence of `query` in `text`.
 */
export function Highlighted({ text, query }: { text: string; query: string }) {
  const ranges = highlightRanges(text, query);
  if (ranges.length === 0) return <>{text}</>;
  const parts: Array<ReactNode> = [];
  let from = 0;
  for (const [start, end] of ranges) {
    if (start > from) parts.push(text.slice(from, start));
    parts.push(
      <mark key={start} className="search-hit">
        {text.slice(start, end)}
      </mark>,
    );
    from = end;
  }
  if (from < text.length) parts.push(text.slice(from));
  return <>{parts}</>;
}

/**
 * `RootNodeRenderer` handles the rendering of root nodes
 */
function RootNodeRenderer(props: NodeRendererProps<RootTreeNode>) {
  const { node, style } = props;
  const data = node.data;
  const type = data.type.split('YORKIE_')[1].toLowerCase();
  const [selectedNode] = useSelectedNode();
  const { query, touchedPaths, containerPaths, onCopy } =
    useContext(DocumentTreeContext);
  const container = isContainer(data);
  // NOTE(hackerwins): The preview is bounded (PreviewMaxChars), so a 200 KB
  // Text costs a few hundred characters per render instead of a full
  // `JSON.stringify` into one span.
  const preview = useMemo(
    () => (container ? '' : previewValue(data)),
    [container, data],
  );
  // NOTE(hackerwins): An open container marks `contains` too, more faintly
  // than a closed one, so the bars lead from the root to the changed rows,
  // including the container a removal marks when the removed row is gone.
  const relation = changeRelation(data.path, touchedPaths, containerPaths);

  return (
    <div
      style={style}
      className={classNames(
        'tree-wrap',
        (relation === 'changed' || relation === 'removed') && 'is-changed',
        relation === 'contains' && 'contains-change',
        relation === 'contains' && node.isOpen && 'is-open',
      )}
      title={relation && RelationTitle[relation]}
    >
      <span
        className={classNames(
          'tree-item',
          data.isLastChild && 'last-child',
          // NOTE(hackerwins): A removed selection keeps its old path, which
          // now names another element, so no row is marked.
          !selectedNode?.removed &&
            selectedNode?.id === data.id &&
            'is-selected',
          node.isFocused && node.tree.isFocused && 'is-focused',
        )}
      >
        <Disclosure isOpen={container ? node.isOpen : undefined} />
        <span className={classNames('icon', type)} title={type}>
          <TypeIcon type={data.type} />
        </span>
        <span className="tree-key">
          <Highlighted text={data.key ?? ''} query={query} />
        </span>
        {container ? (
          <span className="tree-count">{childCountLabel(data)}</span>
        ) : (
          <>
            <span className="tree-colon">:</span>
            <span className="tree-value">
              <Highlighted text={preview} query={query} />
            </span>
          </>
        )}
        <span className="timeticket" title={TimeticketTitle}>
          {data.createdAt}
        </span>
        <span className="tree-actions">
          <button
            type="button"
            tabIndex={-1}
            className="row-action"
            aria-label="Copy path"
            title="Copy path"
            onClick={(e) => {
              e.stopPropagation();
              onCopy('path', data);
            }}
          >
            <CopyPathIcon />
          </button>
          <button
            type="button"
            tabIndex={-1}
            className="row-action"
            aria-label="Copy value"
            title="Copy value (JSON)"
            onClick={(e) => {
              e.stopPropagation();
              onCopy('value', data);
            }}
          >
            <CopyIcon />
          </button>
        </span>
      </span>
    </div>
  );
}

/**
 * `rootChildAccessor` returns the children of the document node.
 */
function rootChildAccessor(node: RootTreeNode): Array<RootTreeNode> {
  if (!isContainer(node)) {
    return null;
  }
  const children = Object.values(node.value) as Array<Devtools.JSONElement>;
  const length = children.length;
  return children.map((v, i) => {
    const path = childPath(node.path, v.key);
    return { ...v, id: path, path, isLastChild: i === length - 1 };
  });
}

const searchMatch = (node: NodeApi<RootTreeNode>, term: string) =>
  matchesQuery(node.data.key, rowPreview(node.data), term);

type RootTreeProps = {
  root: Devtools.JSONElement;
  query: string;
  touchedPaths: ReadonlyArray<string>;
  containerPaths: ReadonlyArray<string>;
  onCopy: DocumentTreeContextValue['onCopy'];
  onOpen: (node: RootTreeNode) => void;
  apiRef: MutableRefObject<TreeApi<RootTreeNode> | undefined>;
};

/**
 * `DocumentArborist` is mounted once per document, so `initialOpenState`,
 * which react-arborist reads only when it mounts, sees that document.
 */
function DocumentArborist({
  root,
  query,
  touchedPaths,
  containerPaths,
  onCopy,
  onOpen,
  apiRef,
}: RootTreeProps) {
  const { ref, width, height } = useResizeObserver();
  const data = useMemo<Array<RootTreeNode>>(
    () => [{ ...root, id: RootPath, path: RootPath }],
    [root],
  );
  const [initialOpenState] = useState(() => collapsedState(root));
  const seen = useRef<Set<string> | undefined>(undefined);

  // NOTE(hackerwins): The collapse rule applies to a container the first time
  // it appears. One that grows past the threshold later, or one the user
  // opened, keeps its state.
  useEffect(() => {
    const first = seen.current === undefined;
    if (first) seen.current = new Set();
    forEachElement(root, (el, path) => {
      if (!isContainer(el) || seen.current.has(path)) return;
      seen.current.add(path);
      if (!first && shouldStartCollapsed(el, path)) apiRef.current?.close(path);
    });
  }, [root, apiRef]);

  const context = useMemo(
    () => ({ query, touchedPaths, containerPaths, onCopy }),
    [query, touchedPaths, containerPaths, onCopy],
  );

  return (
    <DocumentTreeContext.Provider value={context}>
      <div ref={ref} className="arborist-tree-container">
        <ArboristTree
          ref={apiRef}
          data={data}
          className="arborist-tree"
          rowClassName="arborist-tree-row"
          indent={RowIndent}
          rowHeight={RowHeight}
          height={height}
          width={width}
          childrenAccessor={rootChildAccessor}
          initialOpenState={initialOpenState}
          searchTerm={query}
          searchMatch={searchMatch}
          disableDrag
          disableDrop
          disableEdit
          onActivate={(node) => {
            // NOTE(hackerwins): A click or Space activates a row. A container
            // toggles, as in the Elements panel; a leaf opens Detail. Enter
            // opens Detail for either (handled by the Document pane).
            if (isContainer(node.data)) {
              node.toggle();
            } else {
              onOpen(node.data);
            }
          }}
        >
          {RootNodeRenderer}
        </ArboristTree>
      </div>
    </DocumentTreeContext.Provider>
  );
}

/**
 * `RootTree` renders the root object of the document.
 */
export function RootTree(props: RootTreeProps & { docKey: string }) {
  if (!props.root) {
    return <div className="arborist-tree-container" />;
  }
  return <DocumentArborist key={props.docKey} {...props} />;
}
