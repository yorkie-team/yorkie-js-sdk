**Created**: 2026-12-13

# Lessons: Make the devtools panel read like a DevTools panel

## Notes

- Several agents edited one worktree at once without conflicts because each
  owned a file set, and the state they all needed (timeline selection, pane
  open state, notification severity) was written first as a context or a
  typed skeleton. Splitting `styles.css` into one stylesheet per pane before
  the parallel wave was what made the CSS ownable.
- The capture document never attached, so the replay had no actor: `(you)`
  landed on an all-zero client and the inspected client's changes matched no
  presence. `roadmap.ts` now records the attach a real one does.
- Most of the speed-up #1592 measured at 1,000+ changes came from the SDK
  cap showing fewer changes, not from faster replay; with History open the
  slider marks dominated. Measure with the pane open before crediting a
  change.
- `Document.getValueByPath` returns `undefined` for `0`, `false`, `''` and
  `null`, so a Detail that re-reads its node by path cannot open falsy
  primitives. Resolve from the root snapshot instead.
- A notification list that groups problems above the full list shows each
  problem twice; keep one chronological list and filter instead.
