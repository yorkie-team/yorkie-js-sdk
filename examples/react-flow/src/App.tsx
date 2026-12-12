import {
  type CSSProperties,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { JSONArray, useDocument, useYorkie } from '@yorkie-js/react';
import {
  ReactFlow,
  Node,
  Edge,
  Background,
  Controls,
  Panel,
  NodeChange,
  EdgeChange,
  Connection,
  useReactFlow,
  XYPosition,
} from '@xyflow/react';
import ExampleHeader, { type Status } from './ExampleHeader';
import { toPeer, type Peer } from './peer';

type Graph = {
  nodes: JSONArray<Node>;
  edges: JSONArray<Edge>;
};

function App() {
  const { root, presences, update, connection, loading, error } = useDocument<
    Graph,
    Peer
  >();
  const { client } = useYorkie();
  // Presences are keyed by the client's actor ID.
  const myID = client?.getActorID();
  // Selection and measured sizes are local UI state: they are never written
  // to the shared document, so each peer selects independently. The selected
  // IDs are shared through presence instead (see below).
  const [local, setLocal] = useState<
    Record<string, Pick<Node, 'selected' | 'measured'>>
  >({});

  const setLocalState = useCallback(
    (changes: Array<NodeChange | EdgeChange>) => {
      setLocal((prev) => {
        const next = { ...prev };
        for (const c of changes) {
          if (c.type === 'select') {
            next[c.id] = { ...next[c.id], selected: c.selected };
          } else if (c.type === 'dimensions' && c.dimensions) {
            next[c.id] = { ...next[c.id], measured: c.dimensions };
          } else if (c.type === 'remove') {
            delete next[c.id];
          }
        }
        return next;
      });
    },
    [],
  );

  // Share what we have selected through presence. Only IDs still in the
  // document count, so a node a peer removed drops out of our selection. The
  // key only changes when the selection does, not on every drag or resize.
  const selectionKey = useMemo(
    () =>
      root.nodes
        .map((n) => n.id)
        .concat(root.edges.map((e) => e.id))
        .filter((id) => local[id]?.selected)
        .sort()
        .join(','),
    [root, local],
  );
  useEffect(() => {
    if (loading || error) return;
    update((_, presence) =>
      presence.set({ selection: selectionKey ? selectionKey.split(',') : [] }),
    );
  }, [selectionKey, loading, error, update]);

  // Which peers, other than us, have selected each node or edge.
  const peerSelections = useMemo(() => {
    const byID = new Map<string, Array<Peer>>();
    for (const { clientID, presence } of presences) {
      if (clientID === myID) continue;
      const peer = toPeer(presence);
      for (const id of peer.selection) {
        byID.set(id, [...(byID.get(id) ?? []), peer]);
      }
    }
    return byID;
  }, [presences, myID]);

  const onNodesChange = useCallback(
    (changes: Array<NodeChange>) => {
      setLocalState(changes);
      update((r) => {
        for (const c of changes) {
          if (c.type === 'add') {
            r.nodes.push(c.item);
            continue;
          }
          if (c.type !== 'position' && c.type !== 'remove') continue;

          const idx = r.nodes.findIndex((n) => n.id === c.id);
          if (idx === -1) continue;
          if (c.type === 'remove') {
            r.nodes.delete(idx);
          } else if (c.position) {
            r.nodes[idx].position = c.position;
          }
        }
      });
    },
    [setLocalState, update],
  );

  const onEdgesChange = useCallback(
    (changes: Array<EdgeChange>) => {
      setLocalState(changes);
      update((r) => {
        for (const c of changes) {
          if (c.type !== 'remove') continue;
          const idx = r.edges.findIndex((e) => e.id === c.id);
          if (idx !== -1) r.edges.delete(idx);
        }
      });
    },
    [setLocalState, update],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      update((r) => {
        r.edges.push({
          // Random IDs keep edges created by different peers from colliding.
          id:
            crypto.randomUUID?.() ??
            `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          type: 'smoothstep',
          source: connection.source,
          target: connection.target,
          sourceHandle: connection.sourceHandle,
          targetHandle: connection.targetHandle,
        });
      });
    },
    [update],
  );

  const addNode = useCallback(
    (position: XYPosition) => {
      update((r) => {
        r.nodes.push({
          id:
            crypto.randomUUID?.() ??
            `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          data: { label: `Node ${r.nodes.length + 1}` },
          position,
        });
      });
    },
    [update],
  );

  // Merge the local state and peers' selections into the shared nodes and
  // edges. `root` is a new object after every change, local or remote.
  const nodes = useMemo(
    () =>
      root.nodes.map((n) =>
        markPeers({ ...n, ...local[n.id] }, peerSelections.get(n.id)),
      ),
    [root, local, peerSelections],
  );
  const edges = useMemo(
    () =>
      root.edges.map((e) =>
        markPeers({ ...e, ...local[e.id] }, peerSelections.get(e.id)),
      ),
    [root, local, peerSelections],
  );

  // Who is here, us first.
  const people = useMemo(
    () =>
      [...presences]
        .sort(
          (a, b) => Number(b.clientID === myID) - Number(a.clientID === myID),
        )
        .map(({ clientID, presence }) => ({
          clientID,
          isMe: clientID === myID,
          ...toPeer(presence),
        })),
    [presences, myID],
  );

  let status: Status = 'offline';
  if (error) status = 'error';
  else if (loading) status = 'connecting';
  else if (connection === 'connected') status = 'connected';

  return (
    <div className="layout">
      <ExampleHeader title="React Flow" status={status}>
        {people.length > 0 && <PeerList people={people} />}
      </ExampleHeader>
      {error ? (
        <p className="state-message" role="alert">
          Couldn't reach the Yorkie server at{' '}
          {import.meta.env.VITE_YORKIE_API_ADDR}. Check that it's running, then
          reload.
        </p>
      ) : loading ? (
        <p className="state-message">Loading the shared graph…</p>
      ) : (
        <main className="canvas">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            fitView
            fitViewOptions={{ maxZoom: 1 }}
          >
            <Background gap={10} size={1} />
            <Controls />
            <AddNodeButton onAdd={addNode} />
          </ReactFlow>
        </main>
      )}
    </div>
  );
}

/**
 * `markPeers` styles a node or edge that other peers have selected: a dashed
 * outline in the first peer's color, and for nodes a badge with its initial.
 */
function markPeers<T extends Node | Edge>(item: T, peers?: Array<Peer>): T {
  if (!peers?.length) return item;
  const [first] = peers;
  const more = peers.length > 1 ? `+${peers.length - 1}` : '';
  return {
    ...item,
    className: [item.className, 'peer-selected'].filter(Boolean).join(' '),
    style: {
      ...item.style,
      '--peer-color': first.color,
      '--peer-badge': `"${first.name.charAt(0)}${more}"`,
    } as CSSProperties,
  };
}

/**
 * `PeerList` shows who is online as a row of colored initials.
 */
function PeerList({
  people,
}: {
  people: Array<Peer & { clientID: string; isMe: boolean }>;
}) {
  return (
    <ul className="peers" aria-label="Online">
      {people.map((p) => {
        const label = p.isMe ? `${p.name} (you)` : p.name;
        return (
          <li
            key={p.clientID}
            className="peers__avatar"
            data-me={p.isMe || undefined}
            style={{ background: p.color }}
            title={label}
            aria-label={label}
          >
            {p.name.charAt(0)}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * `AddNodeButton` adds a node at the center of the visible canvas.
 */
function AddNodeButton({ onAdd }: { onAdd: (position: XYPosition) => void }) {
  const { screenToFlowPosition } = useReactFlow();

  return (
    <Panel position="top-left">
      <button
        type="button"
        className="button button--primary"
        onClick={(e) => {
          const pane = e.currentTarget
            .closest('.react-flow')!
            .getBoundingClientRect();
          onAdd(
            screenToFlowPosition({
              x: pane.x + pane.width / 2 - 75,
              y: pane.y + pane.height / 2 - 20,
            }),
          );
        }}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M8 3v10M3 8h10"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
        Add node
      </button>
    </Panel>
  );
}

export default App;
