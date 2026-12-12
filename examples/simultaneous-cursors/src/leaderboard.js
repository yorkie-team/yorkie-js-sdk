import { Counter } from '@yorkie-js/react';

// The leaderboard keeps one entry per peer in `root.stats`, keyed by client
// ID: `{ traveled, created, erased, seenAt }`. The first three are Counters,
// so increases from different tabs add up instead of overwriting each other.
// `seenAt` is an ISO string: a millisecond timestamp is past int32 and would
// be stored as a Long, which reads back as a bigint.
export const categories = [
  {
    key: 'traveled',
    label: 'Traveler',
    description: 'Who moved their cursor the farthest.',
    format: (px) => `${((px * 0.0254) / 96).toFixed(2)} m`,
  },
  {
    key: 'created',
    label: 'Creator',
    description: 'Who drew the most strokes.',
    format: (n) => `${n} drawn`,
  },
  {
    key: 'erased',
    label: 'Cleaner',
    description: 'Who erased the most strokes.',
    format: (n) => `${n} erased`,
  },
];

// Cursor travel is added up locally and sent this often, not per move.
export const flushInterval = 1500;
// An offline peer's entry is removed once it has been idle this long. The
// grace covers a peer whose entry arrives before its presence does.
const staleMs = 60 * 1000;

/**
 * `addStat` increases `key` of `clientID`'s entry by `amount`, creating the
 * entry first if this peer has none yet.
 */
export function addStat(root, clientID, key, amount) {
  if (!clientID || amount <= 0) return;
  if (!root.stats) root.stats = {};
  if (!root.stats[clientID]) {
    root.stats[clientID] = {
      traveled: new Counter(0),
      created: new Counter(0),
      erased: new Counter(0),
      seenAt: new Date().toISOString(),
    };
  }
  const entry = root.stats[clientID];
  entry[key].increase(amount);
  entry.seenAt = new Date().toISOString();
}

/**
 * `pruneStats` removes the entries of peers that are offline and idle, so
 * the map holds about as many entries as there are peers online.
 */
export function pruneStats(root, onlineIDs) {
  if (!root.stats) return;
  const now = Date.now();
  for (const clientID of Object.keys(root.stats)) {
    if (onlineIDs.has(clientID)) continue;
    const seenAt = Date.parse(root.stats[clientID].seenAt) || 0;
    if (now - seenAt > staleMs) {
      delete root.stats[clientID];
    }
  }
}

/**
 * `statOf` reads one value of a peer's entry, 0 if it has none.
 */
export function statOf(stats, clientID, key) {
  return Number(stats?.[clientID]?.[key]?.getValue?.() ?? 0);
}
