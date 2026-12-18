# Design Documents

New design documents should be based on [TEMPLATE.md](TEMPLATE.md).

## Contents

- [Agent Harness](agent-harness.md): Cost-ordered local gates, git hooks run from the tracked `.githooks/`, and the phase plan for the `@claude` pipeline ported from the server
- [Channel Lifecycle via RefreshChannel Only](channel-refresh-only.md): Align the SDK with the server's consolidated channel RPC — `RefreshChannel` alone, a TTL/3 heartbeat, and `PeekChannel` for read-only counts
- [Devtools Extension](devtools.md): Message flow between devtools extension and yorkie-js-sdk
- [Polling Sync Mode](polling-sync-mode.md): Stream-less `SyncMode.Polling` for Channel and Document, opt-in alternative to watch streams
- [Pre-Attach Ticket Re-issue](pre-attach-ticket-reissue.md): Re-issue the tickets a document minted before its first attach to the client's actor, so two clients filling one key no longer share `createdAt`s
- [ProseMirror Binding](prosemirror.md): Bidirectional sync between ProseMirror and Yorkie Tree CRDT
- [ProseMirror Native Split/Merge](prosemirror-native-split-merge.md): Use Tree.Edit splitLevel and boundary deletion for splits and merges instead of block replacement
- [One Node per CRDTTreeNodeID](tree-node-id-identity.md): Rules that keep a Tree position resolvable when two nodes claim one ID, mirroring the server
- [Naming Only Nodes No Peer Can Have Collected](gc-safe-anchors.md): How a set on a moved array element and an undo pick positions that garbage collection cannot have removed elsewhere, and why peers see `add` and `remove` for such a set
- [One Live Element per createdAt](element-identity.md): Why a client can stop syncing for good after an undo, what closes the paths that get it there, and why the root cause needs a wire change
- [React Chat Example](react-chat-example.md): A Slack-like example on a workspace Document plus one Document per channel; presence rail, per-person reactions, threads, and a real offline toggle
- [Recovering from a Write Denial](write-denial-recovery.md): Report a `PermissionDenied` push as `auth-error`, and re-anchor the document in place with `Client.resync` instead of re-creating the client
- [Widgets](widgets.md): Drop-in realtime Custom Elements for static pages, `<yorkie-comments>`, `<yorkie-counter>`, `<yorkie-presence>` and `<yorkie-annotations>`; one script tag, a public key, no backend
- [Offline Local Persistence](offline-local-persistence.md): Persist a document and its un-pushed changes to IndexedDB so a reload survives, on top of a server-side stable actor; why rebase-on-restore is rejected

## Guidelines

For significant scope and complex new features, it is recommended to write a
Design Document before starting any implementation work. On the other hand, we
don't need to design documentation for small, simple features and bug fixes.

Writing a design document for big features has many advantages:

- It helps new visitors or contributors understand the inner workings or the
  architecture of the project.
- We can agree with the community before code is written that could waste effort
  in the wrong direction.

While working on your design, writing code to prototype your functionality may
be useful to refine your approach.

Authoring Design document is also proceeded in the same
[contribution flow](../../CONTRIBUTING.md) as normal Pull Request such as
function implementation or bug fixing.
