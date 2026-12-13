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
import type { Devtools } from '@yorkie-js/sdk';
import type { TreeApi } from 'react-arborist';
import { RootTree } from '../components/Tree';
import type { RootTreeNode } from '../components/Tree';
import { flattenTree, JSONDetail, TreeGraph } from '../components/Detail';
import { DetailSplit } from '../components/document/Split';
import { copyText } from '../components/document/clipboard';
import { readDetail } from '../components/document/read';
import {
  collectMatches,
  identityAt,
  isContainer,
  locateElement,
  toPlainJSON,
} from '../components/document/model';
import { useSelectedNode } from '../contexts/SelectedNode';
import type { SelectedNode } from '../contexts/SelectedNode';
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
  // NOTE(hackerwins): The tree's `onOpen` reads the document and its snapshot
  // through refs, so the callback keeps one identity across changes and the
  // tree props stay stable.
  const docRef = useRef(doc);
  docRef.current = doc;
  const rootRef = useRef(root);

  // NOTE(hackerwins): Detail is rebuilt only when the selected value's
  // content changed (`versionKey`), not on every document change. Rebuilding
  // a 5,000-node Tree graph per change cost ~0.6 s.
  const loadDetail = useCallback(
    (node: SelectedNode, snapshot: Devtools.JSONElement, force: boolean) => {
      const current = docRef.current;
      if (!current) return;
      // NOTE(hackerwins): A row opened from the tree has no identity yet; a
      // selection carried across a change follows its element, not its path.
      const identity = node.identity ?? identityAt(snapshot, node.path);
      if (!identity) {
        setSelectedNode(null);
        setDetail(undefined);
        detailKey.current = undefined;
        return;
      }
      const located = locateElement(snapshot, identity, node.path);
      const read = located && readDetail(current, snapshot, located.path);
      if (!located || !read) {
        detailKey.current = undefined;
        setDetail(undefined);
        if (!node.removed)
          setSelectedNode({ ...node, identity, removed: true });
        return;
      }
      const { path } = located;
      if (
        !force &&
        !node.removed &&
        path === node.path &&
        read.key === detailKey.current
      ) {
        return;
      }
      detailKey.current = read.key;
      const { element } = read;
      setSelectedNode({
        ...node,
        id: path,
        path,
        key: element.key,
        type: element.type,
        value: element.value,
        createdAt: element.createdAt,
        identity: identityAt(snapshot, path) ?? identity,
        removed: false,
      });
      setDetail({ key: read.key, json: read.json, tree: read.graph?.() });
    },
    [setSelectedNode],
  );

  useEffect(() => {
    if (!doc) {
      // NOTE(hackerwins): While switching documents the replayed document is
      // null for one round trip. Clearing here keeps the previous document's
      // tree from being rendered under the newly selected key.
      rootRef.current = null;
      setRoot(null);
      setSelectedNode(null);
      setDetail(undefined);
      detailKey.current = undefined;
      return;
    }
    // TODO(chacha912): Enhance to prevent updates when there are no changes in the root.
    const snapshot = doc.toJSForTest();
    rootRef.current = snapshot;
    setRoot(snapshot);
    if (selectedNode) loadDetail(selectedNode, snapshot, false);
  }, [doc]);

  const openNode = useCallback(
    (node: RootTreeNode) => loadDetail(node, rootRef.current, true),
    [loadDetail],
  );

  const closeDetail = useCallback(() => {
    // NOTE(hackerwins): A removed selection's path now names another row, so
    // focus returns to the tree, not to that row.
    const id = selectedNode?.removed ? undefined : selectedNode?.id;
    setSelectedNode(null);
    setDetail(undefined);
    detailKey.current = undefined;
    const api = apiRef.current;
    if (api) {
      if (id) api.focus(id);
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

  const showChange =
    !isLive &&
    !!selectedChangeInfo &&
    selectedChangeInfo.scope !== DocEventScope.Presence;
  const touchedPaths = showChange ? selectedChangeInfo.touchedPaths : NoPaths;
  const containerPaths = showChange
    ? selectedChangeInfo.containerPaths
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

  const closeButton = (
    <button
      type="button"
      className="icon-btn"
      aria-label="Close detail (Esc)"
      title="Close detail (Esc)"
      onClick={closeDetail}
    >
      <CloseIcon />
    </button>
  );

  // NOTE(hackerwins): Detail stays open on a removed element instead of
  // closing or showing whatever now sits at its path, so the developer sees
  // that it went away. In History the element may not exist yet at the
  // selected change; stepping to a change where it does brings it back.
  const removedPane = selectedNode?.removed && (
    <section className="selected-content" aria-label="Detail">
      <div className="toolbar detail-header">
        <code
          className="detail-path detail-path--removed"
          title={selectedNode.path}
        >
          {selectedNode.path}
        </code>
        <span className="toolbar-spacer" />
        {closeButton}
      </div>
      <div className="selected-view detail-removed" role="status">
        <p>
          {isLive
            ? 'This element was removed by a later change.'
            : 'This element does not exist at the selected change. Step through History to find it.'}
        </p>
        <button type="button" className="text-btn" onClick={closeDetail}>
          Close detail
        </button>
      </div>
    </section>
  );

  const isTree = selectedNode?.type === 'YORKIE_TREE';
  const detailPane = selectedNode && !selectedNode.removed && detail && (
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
        {closeButton}
      </div>
      <div className="selected-view">
        {isTree && viewType === 'graph' ? (
          <TreeGraph key={selectedNode.createdAt} nodes={visibleGraphNodes} />
        ) : (
          <JSONDetail key={selectedNode.createdAt} json={detail.json} />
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
              } else if (e.key === 'Escape' && selectedNode) {
                // NOTE(hackerwins): An empty search box has nothing to clear,
                // so Escape falls through to closing Detail as elsewhere.
                e.preventDefault();
                e.stopPropagation();
                closeDetail();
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
              containerPaths={containerPaths}
              onCopy={onCopy}
              onOpen={openNode}
              apiRef={apiRef}
            />
          }
          detail={removedPane || detailPane || null}
        />
      </div>
    </div>
  );
}
