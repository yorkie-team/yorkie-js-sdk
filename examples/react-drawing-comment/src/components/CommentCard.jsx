import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { clampInto } from './DraftBox';
import { CheckIcon, CloseIcon, PauseIcon, PlayIcon, SendIcon } from './icons';

// Below this window width the card docks to the bottom of the screen.
const dockWidth = 520;

/**
 * `timeAgo` describes how long ago `at` (epoch milliseconds) was.
 */
function timeAgo(at, now) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return 'just ago';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(at).toLocaleDateString();
}

function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function Byline({ author, createdAt, now }) {
  return (
    <div className="byline">
      <span className="avatar" style={{ background: author.color }}>
        {author.name?.[0]}
      </span>
      <span className="byline-name">{author.name}</span>
      <span className="byline-time">{timeAgo(createdAt, now)}</span>
    </div>
  );
}

/**
 * `CommentCard` opens from a comment marker: it shows or hides the sketch,
 * replays it, and lists the comment with its replies.
 */
export default function CommentCard({
  comment,
  anchor,
  shown,
  replay,
  onShow,
  onPlay,
  onScrub,
  onReply,
  onResolve,
  onClose,
}) {
  const now = useNow();
  const [reply, setReply] = useState('');
  const cardRef = useRef(null);
  const { duration } = comment.sketch;

  useLayoutEffect(() => {
    const el = cardRef.current;
    if (window.innerWidth < dockWidth) {
      el.style.left = '';
      el.style.top = '';
      return;
    }
    clampInto(el, anchor.left + 18, anchor.top - 10);
  });

  const submit = (e) => {
    e.preventDefault();
    const text = reply.trim();
    if (!text) return;
    onReply(text);
    setReply('');
  };

  return (
    <section
      ref={cardRef}
      className="card"
      aria-label={`Comment by ${comment.author.name}`}
    >
      <div className="card-top">
        <label className="switch">
          <input
            type="checkbox"
            checked={shown}
            onChange={(e) => onShow(e.target.checked)}
          />
          <span className="switch-track" aria-hidden="true" />
          Show drawing
        </label>
        <button
          type="button"
          className="icon-button"
          aria-pressed={comment.resolved}
          aria-label={comment.resolved ? 'Reopen' : 'Resolve'}
          title={comment.resolved ? 'Reopen' : 'Resolve'}
          onClick={onResolve}
        >
          <CheckIcon />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label="Close"
          title="Close"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>

      <div className="replay">
        <button
          type="button"
          className="icon-button"
          aria-label={replay.playing ? 'Pause replay' : 'Replay drawing'}
          title={replay.playing ? 'Pause' : 'Replay'}
          onClick={() => onPlay(!replay.playing)}
        >
          {replay.playing ? <PauseIcon /> : <PlayIcon />}
        </button>
        <input
          type="range"
          className="replay-slider"
          aria-label="Replay position"
          min={0}
          max={Math.max(1, Math.round(duration))}
          step={1}
          value={Math.round(replay.t)}
          onChange={(e) => onScrub(Number(e.target.value))}
        />
      </div>

      <div className="card-body">
        <Byline
          author={comment.author}
          createdAt={comment.createdAt}
          now={now}
        />
        {comment.text && <p className="card-text">{comment.text}</p>}
        {comment.replies.map((r, i) => (
          <div key={i} className="reply">
            <Byline author={r.author} createdAt={r.createdAt} now={now} />
            <p className="card-text">{r.text}</p>
          </div>
        ))}
      </div>

      <form className="input-row" onSubmit={submit}>
        <input
          className="text-input"
          placeholder="Reply"
          aria-label="Reply"
          value={reply}
          maxLength={280}
          onChange={(e) => setReply(e.target.value)}
        />
        <button
          type="submit"
          className="send-button"
          aria-label="Send reply"
          title="Send"
          disabled={!reply.trim()}
        >
          <SendIcon />
        </button>
      </form>
    </section>
  );
}
