**Created**: 2026-12-13

# Lessons: Keep the devtools panel fast and honest on long sessions

## Notes

- The panel cannot be opened outside an extension page, so the
  screenshots bundle `panel/index.tsx` with esbuild next to a mocked
  `chrome` whose port relays `window.postMessage` the way `content.ts` does.
  A real `yorkie.Document({ enableDevtools: true })` on the same page feeds
  it, so the panel sees the SDK's own messages.
- The stale `dist/chrome-mv3-prod` build in a checkout can be months older
  than the source. Bundling from source is the only way to see the current
  panel.
- A baseline that carries only a Snapshot event restores the root and the
  presences but neither the actor nor the online clients: the replay never
  sees `StatusChanged` or `Initialized`. `resetDevtoolsRecording` got away
  with it because it runs during attach, before those events are recorded.
  A restart in the middle of a session does not.
- An exact version compare between the page's SDK and the extension would
  show on most pages: the Web Store updates the extension on its own, the
  app pins the SDK, and pre-releases never match a manifest version. Only
  an SDK newer than the extension risks messages the panel cannot read.

## Self review

Reviewer: `superpowers:requesting-code-review`, three seats over the full
branch diff (SDK recording, panel replay, guards and tooling).

- Round 1 (correctness, tests): blocked on six Important findings —
  baseline drops self and online peers; no test for it; replay validation
  checked only the outer array; version notice too noisy (decided: warn only
  when the SDK is newer); replay effect wiring untested; no test that
  incremental replay equals a full replay on a real Document. All fixed,
  with the minor findings on banner wording, notification `type`, the
  presence test and the capture script.
- Round 2 (design fit, blast radius): blocked on one Important finding —
  the todo record still had every box open and the old "differs" wording.
  Fixed, with the minor ones: `toReplayBaseline` back to private, one
  `restartRecording` for the cap and the reset path, a note on what the
  Proxy view must not be passed to, the capture entry moved to
  `scripts/capture-before-after/index.mjs` (out of `setup.sh`'s hook-source
  glob), stylesheets loaded in the panel page's own order, a
  `scripts/README.md` row. Left as is: the semver parser handles an
  extension pre-release that a manifest cannot carry; it is a few lines and
  keeps the compare symmetric.
- Round 3 (security, docs, design docs): blocked on two Important
  findings — `docs/design/devtools.md` still described an unbounded
  recording with no version check, and the panel kept every notification
  partial while the SDK kept 500. Both fixed, with stale comments, the
  reissue design doc, the devtools README, a 64-character limit on the
  page-controlled version string, and the capture script's scenario check
  and URL encoding. The loop stops here at its bound of three rounds; the
  round-3 fixes went through `verify:fast` but no fourth review round.
- `node <dir>` resolves `index.js`, not `index.mjs`. Moving the capture
  entry into a directory broke the documented command until the docs named
  the file.
