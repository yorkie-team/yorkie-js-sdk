import { useLayoutEffect, useRef } from 'react';
import { MinimizeIcon, PinIcon } from './icons';

/**
 * `clampInto` moves the fixed-position element so it stays inside the
 * window, starting from `left` and `top`.
 */
export function clampInto(el, left, top) {
  if (!el) return;
  const margin = 8;
  const { width, height } = el.getBoundingClientRect();
  const maxLeft = window.innerWidth - width - margin;
  const maxTop = window.innerHeight - height - margin;
  el.style.left = `${Math.max(margin, Math.min(left, maxLeft))}px`;
  el.style.top = `${Math.max(margin, Math.min(top, maxTop))}px`;
}

/**
 * `DraftBox` is the comment box pinned next to the sketch being drawn: a
 * marker dot where the comment will land, a text input and the post
 * button. Minimized, only the dot stays, so the box is out of the way of
 * the pen.
 */
export default function DraftBox({
  anchor,
  color,
  text,
  minimized,
  onText,
  onPost,
  onMinimize,
}) {
  const boxRef = useRef(null);
  useLayoutEffect(() => {
    clampInto(boxRef.current, anchor.left - 4, anchor.top + 14);
  });

  return (
    <>
      <button
        type="button"
        className="marker marker-draft"
        style={{ left: anchor.left, top: anchor.top, background: color }}
        aria-label={minimized ? 'Show comment box' : 'Comment position'}
        onClick={() => onMinimize(false)}
      />
      {!minimized && (
        <form
          ref={boxRef}
          className="draft-box"
          onSubmit={(e) => {
            e.preventDefault();
            onPost();
          }}
        >
          <button
            type="button"
            className="icon-button"
            aria-label="Minimize"
            title="Minimize while drawing"
            onClick={() => onMinimize(true)}
          >
            <MinimizeIcon />
          </button>
          <div className="input-row">
            <input
              className="text-input"
              placeholder="Add a comment"
              aria-label="Comment"
              value={text}
              maxLength={280}
              onChange={(e) => onText(e.target.value)}
            />
            <button
              type="submit"
              className="send-button"
              aria-label="Post comment"
              title="Post comment"
            >
              <PinIcon />
            </button>
          </div>
        </form>
      )}
    </>
  );
}
