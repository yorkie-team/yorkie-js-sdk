import { Counter } from '@yorkie-js/react';

// The leaderboard keeps one entry per peer in `root.stats`, keyed by client
// ID: `{ traveled, created, erased }`, all Counters, so increases from
// different tabs add up instead of overwriting each other.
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
// An offline peer's entry is removed once this tab has seen it offline this
// long. The grace covers a short disconnect and a peer whose entry arrives
// before its presence does.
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
    };
  }
  const entry = root.stats[clientID];
  entry[key].increase(amount);
}

/**
 * `pruneStats` removes the entries of peers that have been offline for
 * `staleMs`, so the map holds about as many entries as there are peers
 * online. `absentSince` is this tab's record of when it first saw each
 * entry's peer offline; a peer that comes back is cleared from it.
 */
export function pruneStats(root, onlineIDs, absentSince) {
  if (!root.stats) return;
  const now = Date.now();
  for (const clientID of absentSince.keys()) {
    if (onlineIDs.has(clientID)) absentSince.delete(clientID);
  }
  for (const clientID of Object.keys(root.stats)) {
    if (onlineIDs.has(clientID)) continue;
    const since = absentSince.get(clientID) ?? now;
    if (now - since > staleMs) {
      delete root.stats[clientID];
      absentSince.delete(clientID);
    } else {
      absentSince.set(clientID, since);
    }
  }
}

/**
 * `statOf` reads one value of a peer's entry, 0 if it has none.
 */
export function statOf(stats, clientID, key) {
  return Number(stats?.[clientID]?.[key]?.getValue?.() ?? 0);
}
