import type { Document, Tree, TreePosStructRange } from '@yorkie-js/sdk';
import type { Node as PMNode } from 'prosemirror-model';
import { Plugin } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { buildPositionMap, yorkieIdxToPmPos } from '@yorkie-js/prosemirror';
import { peerColor } from './utils';

type Presence = {
  username: string;
  color: string;
  // The binding publishes the selection as a range of positions in the Tree.
  selection?: TreePosStructRange;
};
type Peer = { clientID: string; name: string; color: string };

// Chips per block that fit in the gutter. With more people than that, the
// last chip becomes a "+n" for the rest.
const maxPerBlock = 3;

/**
 * `textblockStart` returns the position just before the paragraph or heading
 * that holds `pos`, or `undefined` if `pos` sits between blocks.
 */
function textblockStart(doc: PMNode, pos: number): number | undefined {
  const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)));
  for (let depth = $pos.depth; depth > 0; depth--) {
    if ($pos.node(depth).isTextblock) return $pos.before(depth);
  }
  return undefined;
}

/**
 * `blockAvatarsPlugin` draws, in the left gutter of each paragraph, the
 * avatars of everyone whose caret is in it, including you. It reads each
 * peer's selection from presence, maps it from the Tree to the editor, and
 * groups the peers by the block the caret falls in. The avatars go into
 * `overlay`, which must cover the editor's positioned wrapper.
 */
export function blockAvatarsPlugin<P extends Presence>(
  overlay: HTMLElement,
  doc: Document<{ tree: Tree }, P>,
  myClientID: string,
): Plugin {
  /**
   * `groupByBlock` maps each block start to the peers whose caret is in it.
   */
  function groupByBlock(view: EditorView): Map<number, Array<Peer>> {
    const pmDoc = view.state.doc;
    const groups = new Map<number, Array<Peer>>();
    const add = (pos: number, peer: Peer) => {
      const start = textblockStart(pmDoc, pos);
      if (start === undefined) return;
      groups.set(start, [...(groups.get(start) ?? []), peer]);
    };

    // The tree and the editor can disagree for a moment while the binding
    // applies a remote change. Skip the others then; the next update redraws.
    const tree = doc.getRoot().tree;
    let toPmPos: ((range: TreePosStructRange) => number) | undefined;
    try {
      const map = buildPositionMap(pmDoc, JSON.parse(tree.toJSON()));
      // The binding draws the caret at the end of the range, so use it too.
      toPmPos = (range) =>
        yorkieIdxToPmPos(map, tree.posRangeToIndexRange(range)[1]);
    } catch {
      toPmPos = undefined;
    }

    // Yourself first, from the editor so your avatar moves with no round trip.
    const me = doc.getMyPresence();
    add(view.state.selection.to, {
      clientID: myClientID,
      name: me.username ?? 'Anonymous',
      color: peerColor(me.color),
    });
    for (const { clientID, presence } of doc.getOthersPresences()) {
      if (!toPmPos || !presence.selection) continue;
      try {
        add(toPmPos(presence.selection), {
          clientID,
          name: presence.username ?? 'Anonymous',
          color: peerColor(presence.color),
        });
      } catch {
        // A position from a change this client has not received yet.
      }
    }
    return groups;
  }

  /**
   * `render` redraws every stack, aligned to the first line of its block.
   */
  function render(view: EditorView) {
    overlay.replaceChildren();
    const box = overlay.getBoundingClientRect();
    const content = view.dom.getBoundingClientRect();
    const textLeft =
      content.left + parseFloat(getComputedStyle(view.dom).paddingLeft);

    for (const [start, peers] of groupByBlock(view)) {
      const block = view.nodeDOM(start);
      if (!(block instanceof HTMLElement)) continue;
      const rect = block.getBoundingClientRect();
      const lineHeight =
        parseFloat(getComputedStyle(block).lineHeight) || rect.height;

      const stack = document.createElement('ul');
      stack.className = 'block-avatars';
      stack.style.top = `${rect.top - box.top + lineHeight / 2}px`;
      stack.style.right = `${box.right - textLeft}px`;
      stack.setAttribute(
        'aria-label',
        `In this paragraph: ${peers.map((p) => p.name).join(', ')}`,
      );

      // Names come from other clients, so they go in as text, never as HTML.
      const shown =
        peers.length > maxPerBlock ? peers.slice(0, maxPerBlock - 1) : peers;
      for (const peer of shown) {
        const isMe = peer.clientID === myClientID;
        const avatar = document.createElement('li');
        avatar.className = isMe ? 'block-avatar is-me' : 'block-avatar';
        avatar.style.backgroundColor = peer.color;
        avatar.textContent = peer.name.charAt(0);
        avatar.title = isMe ? 'You' : peer.name;
        stack.appendChild(avatar);
      }
      const rest = peers.length - shown.length;
      if (rest > 0) {
        const more = document.createElement('li');
        more.className = 'block-avatar more';
        more.textContent = `+${rest}`;
        more.title = `${rest} more`;
        stack.appendChild(more);
      }
      overlay.appendChild(stack);
    }
  }

  return new Plugin({
    view(view) {
      // Batch presence events, edits and resizes into one redraw per frame.
      let frame = 0;
      const schedule = () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          render(view);
        });
      };

      // The overlay sits in the editor's own box, so page scroll leaves the
      // stacks in place; only a change in the editor's size moves them.
      const resizeObserver = new ResizeObserver(schedule);
      resizeObserver.observe(view.dom);
      const unsubscribe = doc.subscribe('presence', schedule);
      schedule();

      return {
        // Runs on every local edit, remote edit and selection change.
        update: schedule,
        destroy() {
          cancelAnimationFrame(frame);
          resizeObserver.disconnect();
          unsubscribe();
          overlay.replaceChildren();
        },
      };
    },
  });
}
