/**
 * `Peer` is what each client shares in presence: who it is, and which nodes
 * and edges it has selected. Presence is ephemeral and per client, so a
 * selection disappears when its tab closes, while the graph itself stays in
 * the document.
 */
export type Peer = {
  name: string;
  color: string;
  // IDs of the nodes and edges this client has selected.
  selection: Array<string>;
};

const names = ['Otter', 'Fox', 'Panda', 'Koala', 'Heron', 'Lynx', 'Robin'];

// Orange is left out: it marks your own selection.
const peerColors = ['#fdc433', '#23c176', '#3c9af1', '#f44954', '#855cf9'];

const pick = <T>(items: Array<T>): T =>
  items[Math.floor(Math.random() * items.length)];

/**
 * `createPeer` picks a random name and color for this page load.
 */
export function createPeer(): Peer {
  return { name: pick(names), color: pick(peerColors), selection: [] };
}

/**
 * `toPeer` reads a peer's presence defensively. A tab still running an older
 * build of this example shares `{}`, so missing fields fall back to a
 * neutral guest instead of breaking the page.
 */
export function toPeer(presence: Partial<Peer> | undefined): Peer {
  return {
    name:
      typeof presence?.name === 'string' && presence.name
        ? presence.name
        : 'Guest',
    color: typeof presence?.color === 'string' ? presence.color : '#c2bdba',
    selection: Array.isArray(presence?.selection) ? presence.selection : [],
  };
}
