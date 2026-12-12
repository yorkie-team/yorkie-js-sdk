import { useState } from 'react';
import { categories, statOf } from '../leaderboard';

const maxRows = 5;

function TrophyIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <path
        d="M6 3h8v5a4 4 0 0 1-8 0V3zM6 5H3.5v1.5A2.5 2.5 0 0 0 6 9M14 5h2.5v1.5A2.5 2.5 0 0 1 14 9M10 12v3M7 17h6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Row({ rank, peer, value }) {
  return (
    <li className="leaderboard-row" data-me={peer.isMe}>
      <span className="leaderboard-rank">{rank}</span>
      <span
        className="avatar"
        data-me={peer.isMe}
        style={{ background: peer.color }}
        aria-hidden="true"
      >
        {peer.presence.name?.[0]}
      </span>
      <span className="leaderboard-name">
        {peer.presence.name}
        {peer.isMe && ' (you)'}
      </span>
      <span className="leaderboard-value">{value}</span>
    </li>
  );
}

/**
 * `Leaderboard` ranks the peers online now by each category in
 * `root.stats`. It stays a single trophy button until opened.
 */
export default function Leaderboard({ stats, peers }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState(categories[0].key);
  const category = categories.find((c) => c.key === tab);

  // Peers with the same value share a rank.
  const ranked = peers
    .map((peer) => ({ peer, value: statOf(stats, peer.clientID, tab) }))
    .sort((a, b) => b.value - a.value)
    .map((row, i, rows) => ({
      ...row,
      rank: rows.findIndex(({ value }) => value === row.value) + 1,
    }));
  const shown = ranked.slice(0, maxRows);
  // Your own row is pinned below the ranking when it is not in it.
  const mine = shown.some(({ peer }) => peer.isMe)
    ? null
    : ranked.find(({ peer }) => peer.isMe);

  return (
    <div className="leaderboard-dock" data-native-cursor>
      <button
        type="button"
        className="tool-button leaderboard-toggle"
        aria-label="Leaderboard"
        title="Leaderboard"
        aria-expanded={open}
        aria-controls="leaderboard"
        onClick={() => setOpen(!open)}
      >
        <TrophyIcon />
      </button>
      {open && (
        <section
          id="leaderboard"
          className="leaderboard"
          aria-label="Leaderboard"
        >
          <div className="leaderboard-head">
            <h2 className="leaderboard-title">Leaderboard</h2>
            <button
              type="button"
              className="leaderboard-close"
              aria-label="Close leaderboard"
              title="Close leaderboard"
              onClick={() => setOpen(false)}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                aria-hidden="true"
              >
                <path
                  d="M4 4l8 8M12 4l-8 8"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>
          <div className="leaderboard-tabs" role="tablist">
            {categories.map((c) => (
              <button
                key={c.key}
                type="button"
                role="tab"
                className="leaderboard-tab"
                aria-selected={c.key === tab}
                onClick={() => setTab(c.key)}
              >
                {c.label}
              </button>
            ))}
          </div>
          <p className="leaderboard-description">{category.description}</p>
          <ol className="leaderboard-list">
            {shown.map(({ peer, value, rank }) => (
              <Row
                key={peer.clientID}
                rank={rank}
                peer={peer}
                value={category.format(value)}
              />
            ))}
          </ol>
          {mine && (
            <ol className="leaderboard-list leaderboard-mine">
              <Row
                rank={mine.rank}
                peer={mine.peer}
                value={category.format(mine.value)}
              />
            </ol>
          )}
        </section>
      )}
    </div>
  );
}
