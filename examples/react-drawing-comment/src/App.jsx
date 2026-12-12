import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  YorkieProvider,
  DocumentProvider,
  useDocument,
  useYorkie,
} from '@yorkie-js/react';
import Header from './components/Header';
import Toolbar from './components/Toolbar';
import DraftBox from './components/DraftBox';
import CommentCard from './components/CommentCard';
import {
  bounds,
  decodePoints,
  decodeSketch,
  drawStroke,
  encodePoints,
  encodeStroke,
  maxStrokePoints,
  penColors,
  penSizes,
  touchesStroke,
} from './ink';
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

// Presence carries the sketch a peer is drawing but has not posted yet:
// `{ strokes, live }`, each stroke `{ color, size, points }` with `points`
// encoded as one string. The whole draft travels in every update, so a
// peer that misses one still sees the sketch as it is.
const initialPresence = {
  name: names[Math.floor(Math.random() * names.length)],
  draft: null,
};

// Posted comments live in the document, keyed by ID:
// `{ author: { name, color }, createdAt, x, y, strokes, text, replies,
// resolved }`. Each stroke is `{ color, size, points, dts }`: its points
// and the milliseconds between them, each encoded as one string. Strokes
// never change after posting, so they cost no per-point CRDT elements.
const initialRoot = { comments: {} };

// The document keeps at most this many comments; the oldest go first.
const maxComments = 50;
// Presence is sent at most this often while drawing.
const sendInterval = 40;
// Points closer than this many board pixels to the last one are skipped.
const pointSpacing = 2;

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
 * `viewFor` places the board in the window: its centre at the window's
 * centre, moved by `pan`, and scaled down on small screens so more of it
 * fits.
 */
function viewFor({ width, height }, pan) {
  const fit = Math.min(width / 960, height / 600);
  return {
    cx: width / 2,
    cy: height / 2,
    x: pan.x,
    y: pan.y,
    scale: Math.min(1, Math.max(0.5, fit)),
  };
}

function toScreen(view, x, y) {
  return {
    left: view.cx + (x + view.x) * view.scale,
    top: view.cy + (y + view.y) * view.scale,
  };
}

function toBoard(view, left, top) {
  return {
    x: Math.round((left - view.cx) / view.scale - view.x),
    y: Math.round((top - view.cy) / view.scale - view.y),
  };
}

// Keyboard shortcuts stay quiet while the user types. A focused checkbox
// or slider takes no text, so the shortcuts still work there.
function isTyping(target) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.tagName === 'INPUT') {
    return !['checkbox', 'radio', 'range', 'button'].includes(target.type);
  }
  return ['TEXTAREA', 'SELECT'].includes(target.tagName);
}

// `anchorOf` is where a sketch's comment pins: just above its top-right.
function anchorOf(box) {
  return { x: box.maxX + 12, y: box.minY - 12 };
}

const emptyDraft = () => ({ strokes: [], live: null, lastEnd: 0, dirty: true });

function DrawingBoard() {
  const { client } = useYorkie();
  const { root, presences, update, loading, error, connection } = useDocument();
  const viewport = useViewport();

  const myID = client?.getActorID();
  const me = presences.find((p) => p.clientID === myID)?.presence;
  const myColor = myID ? peerColor(myID) : peerColors[0];

  const [mode, setMode] = useState('move');
  const [pen, setPen] = useState({
    tool: 'pen',
    size: penSizes[1],
    color: penColors[0],
  });
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const view = useMemo(() => viewFor(viewport, pan), [viewport, pan]);

  // Posted comments, decoded once per document change, oldest first.
  const comments = useMemo(() => {
    const all = root.comments?.toJS?.() ?? {};
    return Object.entries(all)
      .map(([id, c]) => ({ id, ...c, sketch: decodeSketch(c.strokes) }))
      .sort((a, b) => a.createdAt - b.createdAt);
  }, [root]);

  // Sketches peers are drawing now, read from their presence.
  const remote = useMemo(
    () =>
      presences
        .filter(({ clientID, presence }) => clientID !== myID && presence.draft)
        .map(({ clientID, presence }) => {
          const { strokes, live } = presence.draft;
          const decoded = [...strokes, live].filter(Boolean).map((s) => ({
            color: s.color,
            size: s.size,
            points: decodePoints(s.points),
          }));
          return {
            clientID,
            name: presence.name,
            color: peerColor(clientID),
            strokes: decoded,
            box: bounds(decoded),
          };
        }),
    [presences, myID],
  );

  // Our own sketch in progress. Pointer events change it many times a
  // second, so it lives in a ref and is drawn from there; presence carries
  // it to peers at most every `sendInterval`. Stroke points and time deltas
  // stay arrays until the sketch is posted.
  const draftRef = useRef(emptyDraft());
  const [draftBox, setDraftBox] = useState(null);
  const [draftText, setDraftText] = useState('');
  const [minimized, setMinimized] = useState(false);

  // The open comment card, the sketches hidden with "Show drawing", and
  // the replay position (milliseconds into the open sketch).
  const [openID, setOpenID] = useState(null);
  const [hidden, setHidden] = useState(() => new Set());
  const [replay, setReplay] = useState({ t: 0, playing: false });
  const open = comments.find((c) => c.id === openID);

  // --- Canvas --------------------------------------------------------------
  const canvasRef = useRef(null);
  const sceneRef = useRef(null);
  const frameRef = useRef(0);

  const draw = useCallback(() => {
    frameRef.current = 0;
    const cnv = canvasRef.current;
    if (!cnv || !sceneRef.current) return;
    const ctx = cnv.getContext('2d');
    const { view, comments, remote, hidden, openID, replay } = sceneRef.current;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    for (const c of comments) {
      // A resolved comment's sketch only shows while its card is open.
      if (hidden.has(c.id) || (c.resolved && c.id !== openID)) continue;
      const until = c.id === openID ? replay.t : Infinity;
      for (const s of c.sketch.strokes) drawStroke(ctx, s, view, until);
    }
    for (const r of remote) {
      for (const s of r.strokes) drawStroke(ctx, s, view);
    }
    const draft = draftRef.current;
    for (const s of draft.strokes) drawStroke(ctx, s, view);
    if (draft.live) drawStroke(ctx, draft.live, view);
  }, []);

  const requestDraw = useCallback(() => {
    if (!frameRef.current) frameRef.current = requestAnimationFrame(draw);
  }, [draw]);

  // Keep the canvas the size of the window (and sharp on HiDPI screens).
  useEffect(() => {
    const cnv = canvasRef.current;
    const dpr = window.devicePixelRatio || 1;
    cnv.width = viewport.width * dpr;
    cnv.height = viewport.height * dpr;
    cnv.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
  }, [viewport, draw]);

  useEffect(() => {
    sceneRef.current = { view, comments, remote, hidden, openID, replay };
    requestDraw();
  }, [view, comments, remote, hidden, openID, replay, requestDraw]);

  useEffect(() => () => cancelAnimationFrame(frameRef.current), []);

  // --- Draft ---------------------------------------------------------------
  // Send the draft to presence when it has changed, at most every
  // `sendInterval`.
  useEffect(() => {
    if (loading || error) return;
    let frameID;
    let lastSent = 0;
    const toPresence = ({ color, size, points }) => ({
      color,
      size,
      points: encodePoints(points),
    });
    const loop = (now) => {
      frameID = requestAnimationFrame(loop);
      const d = draftRef.current;
      if (!d.dirty || now - lastSent < sendInterval) return;
      d.dirty = false;
      lastSent = now;
      const draft =
        d.strokes.length || d.live
          ? {
              strokes: d.strokes.map(toPresence),
              live: d.live && toPresence(d.live),
            }
          : null;
      update((_, p) => p.set({ draft }));
    };
    frameID = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frameID);
  }, [loading, error, update]);

  const changed = () => {
    const d = draftRef.current;
    d.dirty = true;
    requestDraw();
  };

  const clearDraft = () => {
    draftRef.current = emptyDraft();
    setDraftBox(null);
    setDraftText('');
    setMinimized(false);
    requestDraw();
  };

  const startStroke = (pos, gap) => {
    const now = performance.now();
    draftRef.current.live = {
      color: pen.color,
      size: pen.size,
      points: [pos.x, pos.y],
      dts: [Math.round(gap)],
      last: now,
    };
  };

  const endStroke = () => {
    const d = draftRef.current;
    if (!d.live) return;
    const { color, size, points, dts, last } = d.live;
    d.strokes.push({ color, size, points, dts });
    d.lastEnd = last;
    d.live = null;
    setDraftBox(bounds(d.strokes));
    changed();
  };

  const eraseAt = (pos) => {
    const d = draftRef.current;
    const kept = d.strokes.filter(
      (s) => !touchesStroke(s.points, pos.x, pos.y),
    );
    if (kept.length === d.strokes.length) return;
    d.strokes = kept;
    setDraftBox(bounds(kept));
    changed();
  };

  const post = () => {
    const d = draftRef.current;
    if (!d.strokes.length || !me) return;
    const { x, y } = anchorOf(bounds(d.strokes));
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const comment = {
      author: { name: me.name, color: myColor },
      createdAt: Date.now(),
      x,
      y,
      strokes: d.strokes.map(encodeStroke),
      text: draftText.trim(),
      replies: [],
      resolved: false,
    };
    // The sketch leaves presence and lands in the document in one update.
    update((root, p) => {
      root.comments[id] = comment;
      const ids = Object.keys(root.comments).sort(
        (a, b) => root.comments[a].createdAt - root.comments[b].createdAt,
      );
      for (const old of ids.slice(0, Math.max(0, ids.length - maxComments))) {
        delete root.comments[old];
      }
      p.set({ draft: null });
    });
    clearDraft();
    setMode('move');
  };

  // --- Pointer -------------------------------------------------------------
  const gestureRef = useRef(null);

  // A gesture belongs to the pointer that started it: a second finger
  // neither starts another stroke nor feeds or ends this one.
  const onPointerDown = (e) => {
    if (e.button !== 0 || loading || error || gestureRef.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pos = toBoard(view, e.clientX, e.clientY);
    if (mode === 'comment' && pen.tool === 'pen') {
      const d = draftRef.current;
      // The first delta of a stroke is the pause since the previous one.
      startStroke(pos, d.strokes.length ? performance.now() - d.lastEnd : 0);
      gestureRef.current = { type: 'draw', pointerId: e.pointerId };
      changed();
    } else if (mode === 'comment') {
      gestureRef.current = { type: 'erase', pointerId: e.pointerId };
      eraseAt(pos);
    } else {
      gestureRef.current = {
        type: 'pan',
        pointerId: e.pointerId,
        from: { x: e.clientX, y: e.clientY },
        pan,
        moved: false,
      };
    }
  };

  const onPointerMove = (e) => {
    const g = gestureRef.current;
    if (!g || g.pointerId !== e.pointerId) return;
    if (g.type === 'pan') {
      const dx = e.clientX - g.from.x,
        dy = e.clientY - g.from.y;
      if (Math.hypot(dx, dy) > 3) g.moved = true;
      setPan({
        x: g.pan.x + dx / view.scale,
        y: g.pan.y + dy / view.scale,
      });
      return;
    }
    const pos = toBoard(view, e.clientX, e.clientY);
    if (g.type === 'erase') {
      eraseAt(pos);
      return;
    }
    const live = draftRef.current.live;
    if (!live) return;
    const [lx, ly] = live.points.slice(-2);
    if (Math.hypot(pos.x - lx, pos.y - ly) < pointSpacing) return;
    const now = performance.now();
    live.points.push(pos.x, pos.y);
    live.dts.push(Math.round(now - live.last));
    live.last = now;
    // A long stroke is finished here and goes on from the same point.
    if (live.points.length >= maxStrokePoints * 2) {
      endStroke();
      startStroke(pos, 0);
    }
    changed();
  };

  const onPointerUp = (e) => {
    const g = gestureRef.current;
    if (!g || g.pointerId !== e.pointerId) return;
    gestureRef.current = null;
    if (g.type === 'draw') endStroke();
    // A click on the empty board closes the open card.
    if (g.type === 'pan' && !g.moved) setOpenID(null);
  };

  const onWheel = (e) => {
    setPan((p) => ({
      x: p.x - e.deltaX / view.scale,
      y: p.y - e.deltaY / view.scale,
    }));
  };

  // --- Comments ------------------------------------------------------------
  const openComment = (c) => {
    setOpenID(c.id);
    setReplay({ t: c.sketch.duration, playing: false });
  };

  const setShown = (id, shown) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (shown) next.delete(id);
      else next.add(id);
      return next;
    });

  // Replay: move through the open sketch's stored time deltas.
  const duration = open?.sketch.duration ?? 0;
  useEffect(() => {
    if (!replay.playing) return;
    let frameID;
    let prev = performance.now();
    const tick = (now) => {
      const dt = now - prev;
      prev = now;
      setReplay((r) => {
        const t = Math.min(duration, r.t + dt);
        return { t, playing: r.playing && t < duration };
      });
      frameID = requestAnimationFrame(tick);
    };
    frameID = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameID);
  }, [replay.playing, duration]);

  const play = (playing) => {
    if (!open) return;
    if (playing) setShown(open.id, true);
    setReplay((r) => ({
      t: playing && r.t >= duration ? 0 : r.t,
      playing,
    }));
  };

  const editComment = (fn) =>
    update((root) => {
      const c = root.comments[openID];
      if (c) fn(c);
    });

  // --- Keyboard ------------------------------------------------------------
  useEffect(() => {
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      const key = e.key.toLowerCase();
      if (key === 'c') setMode('comment');
      else if (key === 'v') setMode('move');
      else if (key === 'escape') {
        if (openID) setOpenID(null);
        else if (draftBox) clearDraft();
        else setMode('move');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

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

      <canvas
        ref={canvasRef}
        className="board"
        data-mode={mode === 'comment' ? pen.tool : 'move'}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
      />

      {comments.map((c) => {
        const at = toScreen(view, c.x, c.y);
        return (
          <button
            key={c.id}
            type="button"
            className="marker"
            data-open={c.id === openID}
            data-resolved={c.resolved}
            style={{ left: at.left, top: at.top, background: c.author.color }}
            aria-label={`Comment by ${c.author.name}`}
            title={c.text || `Sketch by ${c.author.name}`}
            onClick={() => (c.id === openID ? setOpenID(null) : openComment(c))}
          />
        );
      })}

      {remote.map(
        (r) =>
          r.box && (
            <span
              key={r.clientID}
              className="sketching-tag"
              style={{
                ...toScreen(view, r.box.maxX + 8, r.box.minY - 8),
                background: r.color,
              }}
            >
              {r.name} is sketching
            </span>
          ),
      )}

      {draftBox && (
        <DraftBox
          anchor={(() => {
            const { x, y } = anchorOf(draftBox);
            return toScreen(view, x, y);
          })()}
          color={myColor}
          text={draftText}
          minimized={minimized}
          onText={setDraftText}
          onPost={post}
          onMinimize={setMinimized}
        />
      )}

      {open && (
        <CommentCard
          key={open.id}
          comment={open}
          anchor={toScreen(view, open.x, open.y)}
          shown={!hidden.has(open.id)}
          replay={replay}
          onShow={(shown) => setShown(open.id, shown)}
          onPlay={play}
          onScrub={(t) => setReplay({ t, playing: false })}
          onReply={(text) =>
            editComment((c) =>
              c.replies.push({
                author: { name: me?.name ?? 'Guest', color: myColor },
                text,
                createdAt: Date.now(),
              }),
            )
          }
          onResolve={() =>
            editComment((c) => {
              c.resolved = !c.resolved;
            })
          }
          onClose={() => setOpenID(null)}
        />
      )}

      <div className="dock">
        {mode === 'comment' && (
          <Toolbar
            {...pen}
            onChange={(patch) => setPen((p) => ({ ...p, ...patch }))}
          />
        )}
        <div className="modes" role="group" aria-label="Mode">
          <button
            type="button"
            className="mode-button"
            aria-pressed={mode === 'comment'}
            onClick={() => setMode('comment')}
          >
            <kbd>C</kbd> Comment
          </button>
          <button
            type="button"
            className="mode-button"
            aria-pressed={mode === 'move'}
            onClick={() => setMode('move')}
          >
            <kbd>V</kbd> Move
          </button>
        </div>
      </div>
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
        docKey="react-drawing-comment"
        initialRoot={initialRoot}
        initialPresence={initialPresence}
      >
        <DrawingBoard />
      </DocumentProvider>
    </YorkieProvider>
  );
}
