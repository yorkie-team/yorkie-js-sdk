import { useEffect, useMemo, useRef, useState } from 'react';
import {
  YorkieProvider,
  DocumentProvider,
  useDocument,
  useYorkie,
} from '@yorkie-js/react';
import Header from './components/Header';
import Cursor from './components/Cursor';
import CursorSelections from './components/CursorSelections';
import InkCanvas from './components/InkCanvas';
import Leaderboard from './components/Leaderboard';
import {
  chunkPoints,
  decodePoints,
  encodePoints,
  fadeMs,
  inkScale,
  inkTools,
  maxStrokes,
  savedTools,
  toInk,
  touchesStroke,
} from './ink';
import { addStat, flushInterval, pruneStats } from './leaderboard';
import { createLocal } from './local';
import './App.css';

const rpcAddr = import.meta.env.VITE_YORKIE_API_ADDR;
const names = ['Otter', 'Fox', 'Panda', 'Koala', 'Heron', 'Lynx', 'Robin'];
const peerColors = [
  '#fc8539',
  '#fdc433',
  '#23c176',
  '#3c9af1',
  '#f44954',
  '#855cf9',
];

// `peerColor` derives a colour from the client ID, so every tab agrees on
// which colour belongs to which peer.
function peerColor(clientID) {
  let hash = 0;
  for (const ch of clientID) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return peerColors[Math.abs(hash) % peerColors.length];
}

// `toolOf` names the tool a presence is holding.
function toolOf({ cursorShape, fadeEnabled }) {
  return cursorShape === 'pen' && fadeEnabled ? 'fading' : cursorShape;
}

// Each peer shares its pointer and tool in Presence, together with the
// stroke it is drawing right now. Since the whole stroke travels in every
// update, a peer that misses one still draws the line as it was drawn.
const initialPresence = {
  name: names[Math.floor(Math.random() * names.length)],
  cursorShape: 'cursor',
  fadeEnabled: false,
  // Position as a fraction (0–1) of the viewport, so peers with different
  // window sizes see each other's cursors in the same place.
  cursor: null,
  pointerDown: false,
  overInteractive: false,
  // `{ tool, points }` while drawing, `points` being `[x0, y0, x1, y1, ...]`
  // in ink coordinates (see `ink.js`).
  stroke: null,
};

// Finished strokes are committed to the document, so the ink stays on the
// canvas and a tab that joins later sees it: `{ tool, color, points }`,
// with `points` encoded as one string. `stats` feeds the leaderboard (see
// `leaderboard.js`).
const initialRoot = { strokes: [], stats: {} };

// Moves smaller than this fraction of the viewport are not sent while the
// pointer keeps moving...
const moveThreshold = 0.002;
// ...but once it has rested this many milliseconds, its exact position is
// sent, so peers see the cursor stop where it stopped.
const restDelay = 100;
// Points closer than this many pixels to the last one are not added.
const pointSpacing = 3;
// Presence is sent at most this often; peers glide in between.
const sendInterval = 40;
const interactiveSelector = 'button, input, select, a, [data-native-cursor]';

function useViewport() {
  const [size, setSize] = useState({
    width: window.innerWidth,
    height: window.innerHeight,
  });
  useEffect(() => {
    const onResize = () =>
      setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return size;
}

/**
 * `commitStroke` appends `points` to the document's ink, dropping the
 * oldest strokes past `maxStrokes`.
 */
function commitStroke(root, tool, color, points) {
  root.strokes.push({ tool, color, points: encodePoints(points) });
  while (root.strokes.length > maxStrokes) root.strokes.delete(0);
}

function CursorsCanvas() {
  const { client } = useYorkie();
  const { root, presences, update, loading, error, connection } = useDocument();
  const viewport = useViewport();

  // Presences are keyed by actor ID; the local peer is this client's own.
  const myID = client?.getActorID();
  const me = presences.find((p) => p.clientID === myID)?.presence;

  // Committed ink, decoded once per document change.
  const saved = useMemo(
    () =>
      Array.from(root.strokes ?? [], ({ tool, color, points }) => ({
        tool,
        color,
        points: decodePoints(points),
      })),
    [root],
  );
  // The strokes peers are drawing now. Our own is drawn from `localStroke`.
  const live = useMemo(
    () =>
      presences
        .filter(
          ({ clientID, presence }) => clientID !== myID && presence.stroke,
        )
        .map(({ clientID, presence }) => ({
          ...presence.stroke,
          color: peerColor(clientID),
        })),
    [presences, myID],
  );

  // Our own pointer (`{ x, y, overInteractive }` in pixels, or null) and
  // stroke in progress, drawn as pointer events arrive. Presence is sent at
  // most every `sendInterval`, so drawing ourselves from it would step.
  const [localPointer] = useState(() => createLocal(null));
  const [localStroke] = useState(() => createLocal(null));

  // The event handlers below are set up once, so they read what changes
  // through refs.
  const toolRef = useRef('cursor');
  const colorRef = useRef(peerColors[0]);
  const savedRef = useRef(saved);
  const myIDRef = useRef(myID);
  const onlineRef = useRef(new Set());
  const connectedRef = useRef(false);
  const absentSinceRef = useRef(new Map());
  useEffect(() => {
    if (me) toolRef.current = toolOf(me);
    if (myID) colorRef.current = peerColor(myID);
    savedRef.current = saved;
    myIDRef.current = myID;
    onlineRef.current = new Set(presences.map((p) => p.clientID));
    connectedRef.current = connection === 'connected';
    // Absences seen before an outage say nothing about after it: start the
    // grace afresh once we are back.
    if (!connectedRef.current) absentSinceRef.current.clear();
  }, [me, myID, saved, presences, connection]);

  useEffect(() => {
    if (loading || error) return;

    const position = (e) => ({
      x: e.clientX / window.innerWidth,
      y: e.clientY / window.innerHeight,
    });
    // The latest pointer position not yet sent.
    let pending = null;
    let lastSent = { x: 0, y: 0 };
    let lastSentAt = 0;
    let erasing = false;
    // Cursor travel in pixels not yet added to our `traveled` counter, and
    // the pointer position it was last measured from.
    let traveled = 0;
    let lastPointer = null;
    // The local stroke: `{ tool, points, times, ended, dirty }`. `times`
    // holds when each point was drawn, for fading ink.
    let stroke = null;

    // `showStroke` redraws our stroke after it changes. `points` is shared,
    // not copied: the ink layer reads it when it next draws.
    const showStroke = () =>
      localStroke.set(
        stroke && {
          tool: stroke.tool,
          color: colorRef.current,
          points: stroke.points,
        },
      );

    const addPoint = (pos) => {
      const { points } = stroke;
      // Fading ink held still can fade to nothing; then any point is new.
      if (points.length > 0) {
        const dx = (pos.x - points.at(-2) / inkScale) * window.innerWidth;
        const dy = (pos.y - points.at(-1) / inkScale) * window.innerHeight;
        if (Math.hypot(dx, dy) < pointSpacing) return;
      }
      points.push(toInk(pos.x), toInk(pos.y));
      stroke.times.push(performance.now());
      stroke.dirty = true;
      showStroke();
    };

    // `erase` removes every committed stroke under the pointer, whoever
    // drew it. The cheap check against the last render comes first, so an
    // eraser moving over blank canvas sends nothing.
    const erase = (pos) => {
      const w = window.innerWidth,
        h = window.innerHeight;
      const px = pos.x * w,
        py = pos.y * h;
      if (!savedRef.current.some((s) => touchesStroke(s.points, px, py, w, h)))
        return;
      update((root) => {
        let erased = 0;
        for (let i = root.strokes.length - 1; i >= 0; i--) {
          const points = decodePoints(root.strokes[i].points);
          if (touchesStroke(points, px, py, w, h)) {
            root.strokes.delete(i);
            erased++;
          }
        }
        addStat(root, myIDRef.current, 'erased', erased);
      });
    };

    // Pointer events cover mouse, pen and touch alike.
    const onDown = (e) => {
      if (e.target.closest(interactiveSelector)) return;
      const pos = position(e);
      const tool = toolRef.current;
      stroke = inkTools.includes(tool)
        ? {
            tool,
            points: [toInk(pos.x), toInk(pos.y)],
            times: [performance.now()],
            ended: false,
            dirty: false,
          }
        : null;
      erasing = tool === 'eraser';
      if (erasing) erase(pos);
      localPointer.set({ x: e.clientX, y: e.clientY, overInteractive: false });
      showStroke();
      pending = null;
      lastSent = { ...pos, overInteractive: false };
      lastSentAt = performance.now();
      update((_, p) =>
        p.set({
          cursor: pos,
          pointerDown: true,
          overInteractive: false,
          stroke: stroke && { tool: stroke.tool, points: stroke.points },
        }),
      );
    };

    // `finish` ends the stroke when the pointer is released or leaves.
    // Saved ink moves from presence to the document in one update; fading
    // ink stays in presence and keeps fading until it is gone.
    const finish = (extra) => {
      erasing = false;
      if (stroke && savedTools.includes(stroke.tool)) {
        const { tool, points } = stroke;
        stroke = null;
        update((root, p) => {
          commitStroke(root, tool, colorRef.current, points);
          // A stroke counts once, however many chunks it was saved in.
          addStat(root, myIDRef.current, 'created', 1);
          p.set({ pointerDown: false, stroke: null, ...extra });
        });
        // The update above has already put the stroke in `root`, so the
        // saved layer draws it before the live layer next redraws.
        showStroke();
        return;
      }
      if (stroke) stroke.ended = true;
      update((_, p) => p.set({ pointerDown: false, ...extra }));
    };
    const onUp = () => finish();
    const onLeave = () => {
      pending = null;
      lastPointer = null;
      localPointer.set(null);
      finish({ cursor: null });
    };

    const onMove = (e) => {
      const pos = position(e);
      const overInteractive = !!e.target.closest(interactiveSelector);
      localPointer.set({ x: e.clientX, y: e.clientY, overInteractive });
      if (lastPointer) {
        traveled += Math.hypot(
          e.clientX - lastPointer.x,
          e.clientY - lastPointer.y,
        );
      }
      lastPointer = { x: e.clientX, y: e.clientY };
      pending = { ...pos, overInteractive, at: performance.now() };
      if (stroke && !stroke.ended) addPoint(pos);
    };

    let frameID;
    const loop = (now) => {
      frameID = requestAnimationFrame(loop);

      // Fading ink: drop the points older than `fadeMs`. Once released and
      // empty, the stroke is gone.
      if (stroke?.tool === 'fading') {
        let drop = 0;
        while (drop < stroke.times.length && now - stroke.times[drop] > fadeMs)
          drop++;
        if (drop > 0) {
          stroke.times.splice(0, drop);
          stroke.points.splice(0, drop * 2);
          stroke.dirty = true;
          showStroke();
        }
      }
      if (erasing && pending) erase(pending);

      if (now - lastSentAt < sendInterval) return;
      const patch = {};
      if (pending) {
        const moved = Math.hypot(
          pending.x - lastSent.x,
          pending.y - lastSent.y,
        );
        // A small move is held back, not dropped: it is sent once more
        // moves add up past the threshold, or once the pointer rests.
        const rested = now - pending.at >= restDelay;
        if (
          moved >= moveThreshold ||
          (rested && moved > 0) ||
          pending.overInteractive !== lastSent.overInteractive
        ) {
          lastSent = pending;
          patch.cursor = { x: pending.x, y: pending.y };
          patch.overInteractive = pending.overInteractive;
          pending = null;
        } else if (rested) {
          pending = null;
        }
      }

      let chunk = null;
      if (stroke?.dirty) {
        stroke.dirty = false;
        if (stroke.ended && stroke.points.length === 0) {
          stroke = null;
          patch.stroke = null;
        } else {
          // A long saved stroke is committed in chunks, so a presence update
          // never carries more than `chunkPoints` points. The stroke goes on
          // from the chunk's last point, so the line has no gap.
          if (
            savedTools.includes(stroke.tool) &&
            stroke.points.length >= chunkPoints * 2
          ) {
            chunk = stroke.points;
            stroke.points = chunk.slice(-2);
            stroke.times = stroke.times.slice(-1);
          }
          // Fading ink is capped the same way, dropping its oldest points.
          if (stroke.points.length > chunkPoints * 2) {
            const drop = stroke.points.length / 2 - chunkPoints;
            stroke.points.splice(0, drop * 2);
            stroke.times.splice(0, drop);
          }
          patch.stroke = { tool: stroke.tool, points: stroke.points };
        }
      }

      if (Object.keys(patch).length === 0) return;
      lastSentAt = now;
      const tool = stroke?.tool;
      update((root, p) => {
        if (chunk) commitStroke(root, tool, colorRef.current, chunk);
        p.set(patch);
      });
      // A committed chunk or a capped stroke leaves fewer points to draw.
      if ('stroke' in patch) showStroke();
    };
    frameID = requestAnimationFrame(loop);

    // Cursor travel goes to the counter in whole pixels every
    // `flushInterval`, not per move; the remainder waits for the next flush.
    // Each flush also clears out the entries of peers who left.
    const flushID = setInterval(() => {
      const whole = Math.floor(traveled);
      if (whole < 1) return;
      traveled -= whole;
      update((root) => {
        addStat(root, myIDRef.current, 'traveled', whole);
        // While our watch is down, presences list only us, so everyone
        // would look offline: keep counting travel but prune nothing.
        if (connectedRef.current) {
          pruneStats(root, onlineRef.current, absentSinceRef.current);
        }
      });
    }, flushInterval);

    const root = document.documentElement;
    // The drawn cursor replaces the system one while the canvas is live.
    document.body.classList.add('drawn-cursor');
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('pointermove', onMove);
    root.addEventListener('pointerleave', onLeave);
    return () => {
      cancelAnimationFrame(frameID);
      clearInterval(flushID);
      document.body.classList.remove('drawn-cursor');
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('pointermove', onMove);
      root.removeEventListener('pointerleave', onLeave);
    };
  }, [loading, error, update, localPointer, localStroke]);

  const peers = presences.map(({ clientID, presence }) => ({
    clientID,
    presence,
    color: peerColor(clientID),
    isMe: clientID === myID,
  }));

  return (
    <>
      <Header
        loading={loading}
        error={error}
        connection={connection}
        peers={peers}
      />
      {error && (
        <p className="error-message" role="alert">
          Couldn’t reach the Yorkie server at {rpcAddr}. Check that it’s
          running, then reload.
        </p>
      )}
      <InkCanvas saved={saved} live={live} local={localStroke} />
      {!loading && !error && <Leaderboard stats={root.stats} peers={peers} />}
      {peers.map(({ clientID, presence, color, isMe }) => (
        <Cursor
          key={clientID}
          shape={presence.cursorShape}
          fadeEnabled={presence.fadeEnabled}
          cursor={presence.cursor}
          pointerDown={presence.pointerDown}
          overInteractive={presence.overInteractive}
          color={color}
          viewport={viewport}
          pointer={isMe ? localPointer : undefined}
        />
      ))}
      {me && (
        <CursorSelections
          shape={me.cursorShape}
          fadeEnabled={me.fadeEnabled}
          canClear={saved.length > 0}
          onSelect={(cursorShape, fadeEnabled = false) =>
            update((_, p) => p.set({ cursorShape, fadeEnabled }))
          }
          onClear={() =>
            update((root) => {
              addStat(root, myID, 'erased', root.strokes.length);
              root.strokes = [];
            })
          }
        />
      )}
    </>
  );
}

export default function App() {
  return (
    <YorkieProvider
      apiKey={import.meta.env.VITE_YORKIE_API_KEY}
      rpcAddr={rpcAddr}
    >
      <DocumentProvider
        docKey="simultaneous-cursors"
        initialRoot={initialRoot}
        initialPresence={initialPresence}
      >
        <CursorsCanvas />
      </DocumentProvider>
    </YorkieProvider>
  );
}
