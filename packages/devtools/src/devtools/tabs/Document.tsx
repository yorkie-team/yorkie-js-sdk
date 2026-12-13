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

import type { CSSProperties, Dispatch, SetStateAction } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import classNames from 'classnames';
import { Primitive } from '@yorkie-js/sdk';
import type { Devtools } from '@yorkie-js/sdk';
import type { TreeApi } from 'react-arborist';
import { RootTree } from '../components/Tree';
import type { RootTreeNode } from '../components/Tree';
import { flattenTree, JSONDetail, TreeGraph } from '../components/Detail';
import { DetailSplit } from '../components/document/Split';
import { copyText } from '../components/document/clipboard';
import {
  collectMatches,
  isContainer,
  toPlainJSON,
  versionKey,
} from '../components/document/model';
import { useSelectedNode } from '../contexts/SelectedNode';
import { useTimeline } from '../contexts/Timeline';
import {
  useCurrentDocKey,
  useDocList,
  useYorkieDoc,
} from '../contexts/YorkieSource';
import { DocEventScope } from '../timeline';
import { CloseIcon, CodeIcon, CopyIcon, GraphIcon, SearchIcon } from '../icons';
import { stringifyValue } from '../stringify';

const NoPaths: ReadonlyArray<string> = [];

/** `PresencePaneIcon` draws a window with its right pane. */
const PresencePaneIcon = () => (
  <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect
      x="2"
      y="3"
      width="12"
      height="10"
      rx="1.5"
      stroke="currentColor"
      strokeWidth="1.2"
    />
    <path d="M10 3v10" stroke="currentColor" strokeWidth="1.2" />
  </svg>
);

type Detail = {
  key: string;
  json: string;
  tree: Devtools.TreeNodeInfo | undefined;
};

/**
 * `readDetail` reads what Detail shows for the element at `node.path`, or
 * undefined when the element is gone. Containers show their plain JSON.
 */
function readDetail(
  doc: ReturnType<typeof useYorkieDoc>[0],
  node: RootTreeNode,
): { value: unknown; json: string; key: string; elem: any } | undefined {
  const elem = doc.getValueByPath(node.path) as any;
  if (elem === undefined || elem === null) return undefined;
  let value: unknown;
  if (Primitive.isSupport(elem)) {
    value = elem;
  } else {
    const js = elem.toJSForTest();
    value = isContainer(js) ? toPlainJSON(js) : js.value;
  }
  const json = stringifyValue(value, 2) ?? 'undefined';
  return { value, json, key: versionKey(json), elem };
}

/**
 * Renders the Document tab showing the Yorkie tree and selected node details.
 *
 * @param props.style - Inline styles for the root container.
 * @param props.className - Classes merged onto the root container.
 * @param props.hidePresenceTab - Whether the Presence pane is hidden.
 * @param props.setHidePresenceTab - Setter function to toggle the Presence pane.
 */
export function Document({
  style,
  className,
  hidePresenceTab,
  setHidePresenceTab,
}: {
  style?: CSSProperties;
  className?: string;
  hidePresenceTab: boolean;
  setHidePresenceTab: Dispatch<SetStateAction<boolean>>;
}) {
  const currentDocKey = useCurrentDocKey();
  const { docKeys, selectDocument } = useDocList();
  const [doc] = useYorkieDoc();
  const [selectedNode, setSelectedNode] = useSelectedNode();
  const { selectedChangeInfo, isLive } = useTimeline();
  const [hideRemovedNode, setHideRemovedNode] = useState(true);
  const [viewType, setViewType] = useState<'json' | 'graph'>('graph');
  const [root, setRoot] = useState<Devtools.JSONElement>(null);
  const [detail, setDetail] = useState<Detail | undefined>(undefined);
  const [query, setQuery] = useState('');
  const [matchIndex, setMatchIndex] = useState(-1);
  const [copied, setCopied] = useState('');
  const apiRef = useRef<TreeApi<RootTreeNode> | undefined>(undefined);
  const searchRef = useRef<HTMLInputElement>(null);
  const detailKey = useRef<string | undefined>(undefined);

  // NOTE(hackerwins): Detail is rebuilt only when the selected value's
  // content changed (`versionKey`), not on every document change. Rebuilding
  // a 5,000-node Tree graph per change cost ~0.6 s.
  const loadDetail = useCallback(
    (node: RootTreeNode, force: boolean) => {
      if (!doc) return;
      const read = readDetail(doc, node);
      if (!read) {
        setSelectedNode(null);
        setDetail(undefined);
        detailKey.current = undefined;
        return;
      }
      if (!force && read.key === detailKey.current) return;
      detailKey.current = read.key;
      setSelectedNode({ ...node, value: read.value as never });
      setDetail({
        key: read.key,
        json: read.json,
        tree:
          node.type === 'YORKIE_TREE' ? read.elem.toJSInfoForTest() : undefined,
      });
    },
    [doc, setSelectedNode],
  );

  useEffect(() => {
    if (!doc) {
      // NOTE(hackerwins): While switching documents the replayed document is
      // null for one round trip. Clearing here keeps the previous document's
      // tree from being rendered under the newly selected key.
      setRoot(null);
      setSelectedNode(null);
      setDetail(undefined);
      detailKey.current = undefined;
      return;
    }
    // TODO(chacha912): Enhance to prevent updates when there are no changes in the root.
    setRoot(doc.toJSForTest());
    if (selectedNode) loadDetail(selectedNode, false);
  }, [doc]);

  const openNode = useCallback(
    (node: RootTreeNode) => loadDetail(node, true),
    [loadDetail],
  );

  const closeDetail = useCallback(() => {
    const id = selectedNode?.id;
    setSelectedNode(null);
    setDetail(undefined);
    detailKey.current = undefined;
    const api = apiRef.current;
    if (id && api) {
      api.focus(id);
      (api.listEl.current?.closest('[tabindex]') as HTMLElement)?.focus();
    }
  }, [selectedNode, setSelectedNode]);

  const matches = useMemo(() => collectMatches(root, query), [root, query]);
  useEffect(() => setMatchIndex(-1), [query]);

  const goToMatch = (step: 1 | -1) => {
    if (matches.length === 0) return;
    const next =
      matchIndex === -1
        ? step === 1
          ? 0
          : matches.length - 1
        : (matchIndex + step + matches.length) % matches.length;
    setMatchIndex(next);
    const match = matches[next];
    // NOTE(hackerwins): Only scroll; focusing the row would pull focus out of
    // the search box and the next Enter would not reach it.
    apiRef.current?.scrollTo(match.id);
    openNode(match);
  };

  const onCopy = useCallback(
    async (what: 'path' | 'value', node: RootTreeNode) => {
      const text =
        what === 'path'
          ? node.path
          : stringifyValue(
              isContainer(node) ? toPlainJSON(node) : node.value,
              2,
            );
      const ok = await copyText(text ?? '');
      setCopied(
        ok
          ? `Copied ${what}`
          : `Could not copy the ${what}; select it in Detail`,
      );
    },
    [],
  );
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(''), 1500);
    return () => clearTimeout(t);
  }, [copied]);

  const touchedPaths =
    !isLive &&
    selectedChangeInfo &&
    selectedChangeInfo.scope !== DocEventScope.Presence
      ? selectedChangeInfo.touchedPaths
      : NoPaths;

  const graphNodes = useMemo(() => flattenTree(detail?.tree), [detail]);
  const removedCount = useMemo(
    () => graphNodes.filter((n) => n.isRemoved).length,
    [graphNodes],
  );
  const visibleGraphNodes = useMemo(
    () =>
      hideRemovedNode ? graphNodes.filter((n) => !n.isRemoved) : graphNodes,
    [graphNodes, hideRemovedNode],
  );

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const inField = (e.target as Element).closest('input, select, textarea');
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
      return;
    }
    if (inField) return;
    if (e.key === 'Escape' && selectedNode) {
      e.preventDefault();
      closeDetail();
      return;
    }
    const inTree = (e.target as Element).closest('.arborist-tree-container');
    if (e.key === 'Enter' && inTree) {
      const node = apiRef.current?.focusedNode;
      if (node) {
        e.preventDefault();
        openNode(node.data);
      }
    }
  };

  const isTree = selectedNode?.type === 'YORKIE_TREE';
  const detailPane = selectedNode && detail && (
    <section
      className={classNames(
        'selected-content',
        hideRemovedNode && 'hide-removed-node',
      )}
      aria-label="Detail"
    >
      <div className="toolbar detail-header">
        <code className="detail-path" title={selectedNode.path}>
          {selectedNode.path}
        </code>
        <button
          type="button"
          className="icon-btn"
          aria-label="Copy path"
          title="Copy path"
          onClick={() => onCopy('path', selectedNode)}
        >
          <CopyIcon />
        </button>
        <span className="toolbar-spacer" />
        {isTree && (
          <>
            {viewType === 'graph' && (
              <button
                type="button"
                className="text-btn"
                aria-pressed={!hideRemovedNode}
                disabled={hideRemovedNode && removedCount === 0}
                onClick={() => setHideRemovedNode((v) => !v)}
              >
                {hideRemovedNode
                  ? `Show removed nodes (${removedCount})`
                  : 'Hide removed nodes'}
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              aria-label="JSON view"
              title="JSON view"
              aria-pressed={viewType === 'json'}
              onClick={() => setViewType('json')}
            >
              <CodeIcon />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label="Graph view"
              title="Graph view"
              aria-pressed={viewType === 'graph'}
              onClick={() => setViewType('graph')}
            >
              <GraphIcon />
            </button>
            <span className="toolbar-divider" />
          </>
        )}
        <button
          type="button"
          className="icon-btn"
          aria-label="Close detail (Esc)"
          title="Close detail (Esc)"
          onClick={closeDetail}
        >
          <CloseIcon />
        </button>
      </div>
      <div className="selected-view">
        {isTree && viewType === 'graph' ? (
          <TreeGraph key={selectedNode.id} nodes={visibleGraphNodes} />
        ) : (
          <JSONDetail key={selectedNode.id} json={detail.json} />
        )}
      </div>
    </section>
  );

  return (
    <div
      className={classNames('yorkie-root content-wrap', className)}
      style={style}
      onKeyDown={onKeyDown}
    >
      <div className="toolbar document-toolbar">
        {docKeys.length > 1 ? (
          <select
            className="doc-select"
            aria-label="Document"
            value={currentDocKey}
            onChange={(e) => {
              selectDocument(e.target.value);
            }}
          >
            {docKeys.map((docKey) => (
              <option key={docKey} value={docKey}>
                {docKey}
              </option>
            ))}
          </select>
        ) : (
          <span className="toolbar-title" title={currentDocKey}>
            {currentDocKey || 'Document'}
          </span>
        )}
        <div className="document-search">
          <SearchIcon />
          <input
            ref={searchRef}
            type="search"
            aria-label="Search keys and values"
            placeholder="Search keys and values"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                goToMatch(e.shiftKey ? -1 : 1);
              } else if (e.key === 'Escape' && query) {
                e.preventDefault();
                e.stopPropagation();
                setQuery('');
              }
            }}
          />
          {query.trim() && (
            <span className="document-search-count" aria-live="polite">
              {matches.length === 0
                ? 'No matches'
                : matchIndex === -1
                  ? `${matches.length} found`
                  : `${matchIndex + 1} of ${matches.length}`}
            </span>
          )}
        </div>
        <span className="toolbar-spacer" />
        <span className="document-copied" role="status" aria-live="polite">
          {copied}
        </span>
        <button
          type="button"
          className="icon-btn"
          aria-label="Show Presence pane"
          aria-pressed={!hidePresenceTab}
          title={hidePresenceTab ? 'Show Presence pane' : 'Hide Presence pane'}
          onClick={() => {
            setHidePresenceTab((v: boolean) => !v);
          }}
        >
          <PresencePaneIcon />
        </button>
      </div>

      <div className="content">
        <DetailSplit
          tree={
            <RootTree
              root={root}
              docKey={currentDocKey ?? ''}
              query={query}
              touchedPaths={touchedPaths}
              onCopy={onCopy}
              onOpen={openNode}
              apiRef={apiRef}
            />
          }
          detail={detailPane || null}
        />
      </div>
    </div>
  );
}
