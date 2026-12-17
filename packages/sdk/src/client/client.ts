/*
 * Copyright 2020 The Yorkie Authors. All rights reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { ActorID } from '@yorkie-js/sdk/src/document/time/actor_id';
import {
  createClient as createConnectClient,
  Client as ConnectClient,
  ConnectError,
  Code as ConnectCode,
} from '@connectrpc/connect';
import {
  createConnectTransport,
  createGrpcWebTransport,
} from '@connectrpc/connect-web';
import {
  YorkieService,
  WatchResponse,
} from '@yorkie-js/sdk/src/api/yorkie/v1/yorkie_pb';
import {
  DocEventType as PbDocEventType,
  ChannelEvent_Type as PbChannelEventType,
  ChangePack as PbChangePack,
} from '@yorkie-js/sdk/src/api/yorkie/v1/resources_pb';
import {
  converter,
  errorCodeOf,
  errorMetadataOf,
  isErrorCode,
} from '@yorkie-js/sdk/src/api/converter';
import { RevisionSummary } from '@yorkie-js/sdk/src/api/revision';
import { ChangePack } from '@yorkie-js/sdk/src/document/change/change_pack';
import {
  ChangeApplyError,
  Code,
  YorkieError,
} from '@yorkie-js/sdk/src/util/error';
import { logger } from '@yorkie-js/sdk/src/util/logger';
import { hasStrongRandomSource, uuid } from '@yorkie-js/sdk/src/util/uuid';
import { Attachment, WatchStream } from '@yorkie-js/sdk/src/client/attachment';
import {
  Document,
  DocStatus,
  Indexable,
  DocEventType,
  StreamConnectionStatus,
  DocSyncStatus,
  LocalChangesDroppedReason,
  ReissueToken,
} from '@yorkie-js/sdk/src/document/document';
import {
  Change,
  ChangeStruct,
} from '@yorkie-js/sdk/src/document/change/change';
import { OpSource } from '@yorkie-js/sdk/src/document/operation/operation';
import { createAuthInterceptor } from '@yorkie-js/sdk/src/client/auth_interceptor';
import { createMetricInterceptor } from '@yorkie-js/sdk/src/client/metric_interceptor';
import { validateSerializable } from '../util/validator';
import {
  Channel,
  ChannelStatus,
  ChannelEventType,
  BroadcastOptions,
} from '@yorkie-js/sdk/src/channel/channel';
import { Attachable } from './attachable';
import { markInjectorError } from '@yorkie-js/sdk/src/client/retryable';
import { DocStore, StoredChange } from '@yorkie-js/sdk/src/client/doc-store';
import {
  PersistState,
  shouldCompact,
} from '@yorkie-js/sdk/src/client/persist-policy';
import {
  SessionLock,
  SessionLockHandle,
  WebLocksSessionLock,
  acquireSessionLock,
} from '@yorkie-js/sdk/src/client/session-lock';
import {
  runWatchStream,
  watchHeartbeatInterval,
} from '@yorkie-js/sdk/src/client/watch';

/**
 * `Key` is a string representing the key of Document or Channel.
 */
type Key = string;

/**
 * `SyncMode` defines synchronization modes for the PushPullChanges API
 * (documents) and the RefreshChannel heartbeat (channels).
 */
export enum SyncMode {
  /**
   * `Manual` mode indicates that changes are not automatically pushed or pulled.
   */
  Manual = 'manual',

  /**
   * `Realtime` mode indicates that changes are automatically pushed and pulled.
   */
  Realtime = 'realtime',

  /**
   * `RealtimePushOnly` mode indicates that only local changes are automatically pushed.
   *
   * The reply to a push-only request is taken as a push ack only: its
   * client-seq acknowledgement and pack metadata, never remote state and never
   * its version vector. Garbage-collecting with that vector would purge
   * tombstones that the remote changes this document has not pulled yet may
   * anchor on, leaving them unapplicable once it resumes pulling.
   */
  RealtimePushOnly = 'realtime-pushonly',

  /**
   * `RealtimeSyncOff` mode indicates that changes are not automatically pushed or pulled,
   * but the watch stream is kept active.
   */
  RealtimeSyncOff = 'realtime-syncoff',

  /**
   * `Polling` mode runs the sync loop without opening a watch stream.
   * - For Channel: heartbeat refreshes TTL and brings sessionCount.
   * - For Document: PushPullChanges runs at the polling interval. Remote
   *   changes arrive on the next tick (latency = interval). Not suitable
   *   for collaborative editing — use Realtime for that.
   */
  Polling = 'polling',
}

/**
 * `ClientStatus` represents the status of the client.
 */
export enum ClientStatus {
  /**
   * `Deactivated` means that the client is not activated. It is the initial
   * status of the client. If the client is deactivated, all `Document`s of the
   * client are also not used.
   */
  Deactivated = 'deactivated',

  /**
   * `Activated` means that the client is activated. If the client is activated,
   * all `Document`s of the client are also ready to be used.
   */
  Activated = 'activated',
}

/**
 * `ClientCondition` represents the condition of the client.
 */
export enum ClientCondition {
  /**
   * `SyncLoop` is a key of the sync loop condition.
   */
  SyncLoop = 'SyncLoop',

  /**
   * `WatchLoop` is a key of the watch loop condition.
   */
  WatchLoop = 'WatchLoop',
}

/**
 * `ClientOptions` are user-settable options used when defining clients.
 */
// Hoisted out of the append path: this is the hot loop the incremental design
// exists to make cheap, and allocating a codec per change works against that.
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * `unretryableWriteCodes` are the server codes for a push refused on its
 * content rather than on conditions: the same pack re-sent is re-measured
 * against the same gate and refused again. Kept in one place because three
 * sites read it — the sync loop's parking of the rejected attachment, the
 * `write-rejected` event, and `handleConnectError`'s non-retry answer.
 */
const unretryableWriteCodes = [
  Code.ErrDocumentSizeExceedsLimit,
  Code.ErrChangeTooLarge,
] as const;

/**
 * `keepaliveHeader` marks a request that must be issued with `fetch`'s
 * `keepalive` option, which lets it outlive the page that sent it.
 *
 * It travels on the request rather than on a field the transport reads at
 * fetch time: connect awaits its interceptor chain before calling the
 * transport's `fetch`, so a flag set around the `rpcClient.<rpc>()` call and
 * cleared when that call returns is already false by the time the real fetch
 * reads it. The transport strips the header before the request leaves.
 */
const keepaliveHeader = 'x-yorkie-keepalive';

export interface ClientOptions {
  /**
   * `rpcAddr` is the address of the RPC server. It is used to connect to
   * the server.
   */
  rpcAddr?: string;

  /**
   * `key` is the client key. It is used to identify the client.
   * If not set, a random key is generated from the runtime's CSPRNG; a
   * runtime with no Web Crypto cannot generate one unguessably, so the
   * constructor throws `ErrInvalidArgument` there rather than activate under
   * a key another client can predict. Pass `key` to support such a runtime.
   *
   * That random default is minted per `Client` instance, so it differs on every
   * launch. **Offline persistence requires a stable key**: the server derives
   * the actor stamped into every change from the project and this key, and it
   * also scopes the {@link ClientOptions.store} keys
   * (`apiKey/clientKey/docKey`). A new key therefore does not address the
   * previous launch's entries at all — the restore finds nothing, the un-pushed
   * edits are lost *silently* (no {@link DocEventType.LocalChangesDropped}
   * event: the `actor-mismatch` guard in
   * {@link Document.restoreFromBytes} only fires when the *same* store key is
   * reached under a different actor), and the previous namespace is orphaned.
   * `DocStore` exposes no enumeration or prune, so nothing can reclaim those
   * entries afterwards and a durable backend grows without bound, one dead
   * namespace per launch.
   *
   * An app setting `store` must therefore pass a key it persists itself and
   * reuses on the next launch. Make it an **opaque random value the app mints
   * once** — `crypto.randomUUID()` kept in local storage, say — scoped to the
   * signed-in user and cleared on sign-out. Do **not** derive it from a user
   * id, a device id, an email, or anything else guessable or shared:
   *
   * - The key is an identifier, not a credential. It is sent verbatim in
   *   `ActivateClientRequest.client_key` and nothing proves the caller owns it,
   *   so a guessable key lets another client of the same project activate under
   *   the same derived actor and attribute changes to it.
   * - A key shared between users of one browser (a device id) gives them one
   *   store namespace. `attach` loads and rehydrates the persisted bytes
   *   locally *before* the attach RPC, so the previous user's document content
   *   and un-pushed edits would surface in the next user's session ahead of any
   *   server authorization.
   */
  key?: string;

  /**
   * `apiKey` is the API key of the project. It is used to identify the project.
   * If not set, API key of the default project is used.
   */
  apiKey?: string;

  /**
   * `metadata` is the metadata of the client. It is used to store additional
   * information about the client.
   */
  metadata?: Record<string, string>;

  /**
   * `authTokenInjector` is a function that provides a token for the auth webhook.
   * When the webhook response status code is 401, this function is called to refresh the token.
   * The `reason` parameter is the reason from the webhook response.
   *
   * If the function rejects, the client keeps the previous token, and its
   * loops (the sync loop, the Watch streams and broadcast retries) do not
   * call the function again for a while: 1s after the first failure,
   * doubling up to 30s, jittered. A loop that got a 401 retries on its own
   * after its usual delay, or once that time is up if it is later, but
   * waits at most 5s for it, so the loops come back once the token API
   * does. A one-shot call such as `detach`, `remove` or `sync` calls the
   * function on every 401, as before: it throws the function's error if the
   * function rejects, and the `ErrUnauthenticated` it received otherwise;
   * retrying it is up to the caller. `attach` calls the function on its
   * first 401 the same way, but once the function resolves it resends the
   * attach request under the new token, once, and throws whatever that resend
   * throws; a 401 on the resend does not call the function again. The first
   * try of `broadcast`
   * calls it the same way and throws the function's error if it rejects;
   * otherwise `broadcast` retries as usual.
   *
   * A rejection is treated as transient. When the function can tell that a
   * refresh will never succeed (for example, the token API answers that the
   * user is signed out), the app should deactivate the client to stop the
   * retries. If the server refuses the deactivation with a 401 as well and
   * the function rejects again, `deactivate` still stops the client locally
   * and throws the function's error; the server reaps it after its
   * `clientDeactivateThreshold`.
   */
  authTokenInjector?: (reason?: string) => Promise<string>;

  /**
   * `syncLoopDuration` is the duration of the sync loop. After each sync loop,
   * the client waits for the duration to next sync. The default value is
   * `50`(ms).
   */
  syncLoopDuration?: number;

  /**
   * `retrySyncLoopDelay` is the delay of the retry sync loop. If the sync loop
   * fails, the client waits for the delay to retry the sync loop, or up to 5s
   * after a 401 while the token refresh backs off (see `authTokenInjector`).
   * The default value is `1000`(ms).
   */
  retrySyncLoopDelay?: number;

  /**
   * `reconnectStreamDelay` is the delay of the reconnect stream. If the stream
   * is disconnected, the client waits for the delay to reconnect the stream,
   * or up to 5s after a 401 while the token refresh backs off (see
   * `authTokenInjector`). The default value is `1000`(ms).
   */
  reconnectStreamDelay?: number;

  /**
   * `channelHeartbeatInterval` is the interval of the channel heartbeat (ms).
   * The client sends a `RefreshChannel` heartbeat to refresh the channel
   * session TTL. The default value is `5000` (ms) — co-tuned to the server's
   * `ChannelSessionTTL` (15 s) at TTL/3. Values larger than the server TTL
   * risk premature session expiry.
   */
  channelHeartbeatInterval?: number;

  /**
   * `watchHeartbeatInterval` is the interval (ms) at which the client asks the
   * server to send a heartbeat on an idle Watch stream, so that a half-open
   * stream is noticed and reconnected. It is a request, not a setting: the
   * server clamps it to its own bounds and the client times a silent stream
   * out at three times the interval the server actually uses. `0` asks for no
   * heartbeats, which also leaves the stream without an idle timeout. The
   * default value is `20000` (ms).
   *
   * Unlike `channelHeartbeatInterval`, which is how often the client sends
   * `RefreshChannel` to keep a channel session alive, this is how often the
   * server writes to the client's Watch stream.
   */
  watchHeartbeatInterval?: number;

  /**
   * `userAgent` is the user agent of the client. It is used to identify the
   * client.
   */
  userAgent?: string;

  /**
   * `useGrpcWebTransport` determines the transport protocol.
   * If true, uses gRPC-Web transport for backward compatibility.
   * If false (default), uses Connect Protocol transport.
   */
  useGrpcWebTransport?: boolean;

  /**
   * `deactivateOnUnload` controls whether the client registers a
   * `beforeunload` listener during `activate()` that deactivates the client
   * when the page is unloaded. The default value is `true`.
   *
   * Setting this to `false` skips the listener registration. This is useful
   * for apps that don't need GC or presence cleanup on unload (for example,
   * `disableGC` documents without collaboration): the unload-time
   * deactivate becomes pure overhead and its `fetch({ keepalive: true })`
   * request can reject mid-flight during hard navigation, surfacing as an
   * unhandled `[unknown]` `ConnectError`. The server reaps the stale
   * client after its `clientDeactivateThreshold`, so opting out is safe.
   */
  deactivateOnUnload?: boolean;

  /**
   * `store` is a pluggable persistence backend for offline document state.
   * When set, the client writes one base snapshot at attach and then **appends
   * each local change**, so recording an edit costs the size of that edit
   * rather than of the whole document. The log is compacted back into a
   * snapshot once it grows large relative to it. A sync that only acks a push
   * writes the small `meta` header; a sync that pulls content writes a
   * snapshot, because the log carries local changes only. On `attach` the
   * document is rehydrated from the snapshot and the log is replayed over it,
   * so un-pushed local changes survive a reload. The
   * restored checkpoint is presented in the attach ChangePack so the server
   * seeds the client's document sequence from it and re-accepts the re-pushed
   * local changes. When unset (the default), no persistence happens.
   *
   * For offline persistence you also want `deactivateOnUnload: false`: the
   * default `true` deactivates the client on page unload, which detaches
   * documents server-side and defeats the point of resuming un-pushed local
   * changes on the next load. Setting `store` therefore auto-defaults
   * `deactivateOnUnload` to `false`; pass it explicitly to override.
   *
   * You **must** also set {@link ClientOptions.key} to an opaque random value
   * the app mints once and reuses across launches. Both the store keys and the
   * actor recovery is keyed by are derived from it, and the default is a fresh
   * random key per `Client`, so leaving it unset means every restart silently
   * loses every un-pushed change and orphans the previous launch's entries.
   * This cannot be defaulted correctly — only the app knows what identity
   * should outlive the process — so the client warns rather than guessing. See
   * {@link ClientOptions.key} for why the value must not be a user id, a device
   * id, or anything else guessable or shared between users of one browser.
   */
  store?: DocStore;

  /**
   * `sessionLock` is the single-active-session guard used only on the offline
   * persistence path (when `store` is set). Offline persistence derives a
   * stable actor from the app's clientKey, so two tabs of the same app+user
   * share it; two live tabs would share one server checkpoint and mint
   * colliding `clientSeq` values — silent edit loss. On `attach` the client
   * acquires a lock keyed by `apiKey/clientKey/docKey` and holds it for the
   * attachment lifetime; if it is already held (another tab) the attach fails
   * fast. The default {@link WebLocksSessionLock} uses the Web Locks API: a
   * no-op where the runtime lacks it (Node before 24.5), process-wide in Node
   * 24.5+. Inject a fake for testing. Ignored when
   * `store` is unset (non-persistence clients keep today's behavior).
   */
  sessionLock?: SessionLock;

  /**
   * `maxPersistBytes` caps the size of a snapshot this client is willing to
   * write. A document whose snapshot exceeds it stops being persisted and a
   * {@link DocEventType.PersistDisabled} event is published; editing is
   * unaffected.
   *
   * Only snapshots are measured. Appends are a few hundred bytes regardless of
   * document size, so they need no budget — the budget exists for the one
   * operation whose cost scales with the document.
   *
   * Unset means no limit.
   */
  maxPersistBytes?: number;

  /**
   * `maxPersistMillis` caps how long serializing a snapshot may block the main
   * thread before this client gives up persisting the document. Same effect
   * and same event as {@link maxPersistBytes}. Unset means no limit.
   */
  maxPersistMillis?: number;
}

/**
 * `DeactivateOptions` are user-settable options used when deactivating clients.
 */
export interface DeactivateOptions {
  /**
   * `keepalive` is used to enable the keepalive option when deactivating.
   * If true, the client will request deactivation immediately using `fetch`
   * with the `keepalive` option enabled. This is useful for ensuring the
   * deactivation request can continue even if the page is being unloaded.
   * Local teardown and the returned Promise do not wait for the response.
   * Late responses and errors are ignored, including authentication errors;
   * this does not confirm that the server accepted the deactivation.
   */
  keepalive?: boolean;

  /**
   * `synchronous` is used to enable the synchronous option when deactivating.
   * If true, the server will wait for all pending operations to complete
   * before deactivating.
   */
  synchronous?: boolean;
}

/**
 * `AttachOptions` are user-settable options used when attaching documents.
 */
export interface AttachOptions<R, P> {
  /**
   * `initialRoot` is the initial root of the document. It is used to
   * initialize the document. It is used when the fields are not set in the
   * document.
   */
  initialRoot?: R;

  /**
   * `initialPresence` is the initial presence of the client.
   */
  initialPresence?: P;

  /**
   * `syncMode` defines the synchronization mode of the document.
   */
  syncMode?: SyncMode;

  /**
   * `documentPollInterval` (ms) — only used when `syncMode` is `Polling`.
   * Default: 3000.
   */
  documentPollInterval?: number;

  /**
   * `schema` is the schema of the document. It is used to validate the
   * document.
   */
  schema?: string;

  /**
   * `disableGC` declares that this attachment will not produce or consume
   * tombstones. The server skips minVV tracking and omits the response
   * VersionVector for this client. Use only with Counter or primitive
   * workloads; misuse on a document that uses Tree, Text, or Array
   * deletions leads to undefined GC behavior on this client.
   *
   * This option controls the wire contract with the server. It is
   * distinct from any local-only GC toggle on the Document.
   */
  disableGC?: boolean;

  /**
   * `disablePresence` declares that this document does not use presence.
   * The first client to attach a document sets the persisted server-side
   * flag — subsequent attaches inherit the fixated value regardless of
   * what they pass. The client uses the server response to gate
   * `Document.update`'s presence emits (silently dropped) and skips the
   * initial `presence.set(opts.initialPresence)` emitted on attach.
   *
   * If omitted, the resolved value is `doc.isPresenceDisabled()` (the
   * value seeded from `DocumentOptions.disablePresence`, then overwritten
   * by any previous attach response on the same Document instance), with
   * a final fallback of `false`.
   */
  disablePresence?: boolean;
}

/**
 * `ResyncOptions` are the options of {@link Client.resync}.
 */
export interface ResyncOptions<P> {
  /**
   * `discardLocalChanges` must be `true`: the un-pushed local changes are
   * taken out of the queue and returned to the caller instead of being sent
   * again. There is no non-discarding form — the server refused those changes,
   * and re-presenting them is what wedged the document in the first place.
   * It is spelled out at the call site so the data loss is never implicit.
   */
  discardLocalChanges: true;

  /**
   * `initialPresence` is the presence to attach with. Defaults to the
   * document's current presence, so a recovery keeps the cursor the user is
   * holding: presence is not what the server refused.
   */
  initialPresence?: P;
}

/**
 * `AttachChannelOptions` are user-settable options used when attaching channels.
 */
export interface AttachChannelOptions {
  /**
   * `syncMode` selects how the channel keeps presence in sync with the server.
   * Default is `SyncMode.Realtime`.
   * - `SyncMode.Realtime`: open a watch stream and run the heartbeat. Required
   *   to receive broadcast events.
   * - `SyncMode.Polling`: heartbeat-only. No watch stream is opened. The
   *   heartbeat refreshes TTL and brings the latest sessionCount. Recommended
   *   for large channels where broadcast is not needed.
   * - `SyncMode.Manual`: no automatic activity. Caller must invoke `sync()`.
   */
  syncMode?: SyncMode;

  /**
   * `channelHeartbeatInterval` overrides the heartbeat interval (ms) for
   * this attachment. If unset, the client-level default
   * (`ClientOptions.channelHeartbeatInterval`, default 5000 ms) applies
   * to both Realtime and Polling modes.
   */
  channelHeartbeatInterval?: number;
}

/**
 * `DefaultDocumentPollIntervalMs` is the default poll interval (ms) for
 * `SyncMode.Polling` documents when the user has not set an explicit
 * `documentPollInterval`.
 */
const DefaultDocumentPollIntervalMs = 3000;

/**
 * `DefaultChannelHeartbeatMs` is the default heartbeat interval for both
 * Realtime and Polling channel modes. Co-tuned to the server's
 * `ChannelSessionTTL` (15 s) at TTL/3.
 */
const DefaultChannelHeartbeatMs = 5000;

/**
 * `AuthRetryMaxWaitMs` caps how long a loop retry that got a 401 waits for
 * the token refresh backoff. The rest of the client expects a failed loop to
 * run again soon: a channel session lapses after the server's 15s TTL, and a
 * refresh that succeeds elsewhere (a one-shot call, another loop) should take
 * effect without waking anything. The default heartbeat, TTL/3, keeps both.
 */
const AuthRetryMaxWaitMs = DefaultChannelHeartbeatMs;

/**
 * `DefaultWatchHeartbeatMs` is the default heartbeat interval a client asks
 * the server for on its Watch streams: short enough to notice a half-open
 * stream in about a minute, and below the idle timeout of a typical proxy or
 * load balancer.
 */
const DefaultWatchHeartbeatMs = 20000;

/**
 * `KeepaliveFlushTimeoutMs` bounds how long a keepalive `DeactivateClient`
 * waits on the detaches that carry the last local changes. The wait is what
 * orders the two on the server, so it is generous: by the time a detach is
 * this late, the server has long since applied it and only its response is
 * outstanding. Past that, sending `DeactivateClient` is worth the remaining
 * risk of racing a detach, because a caller that is still running — an SPA
 * unmount, a page that resumes from the back/forward cache — would otherwise
 * leave the client activated on the server until its deactivate threshold.
 */
const KeepaliveFlushTimeoutMs = 10000;

/**
 * `DefaultClientOptions` is the default options for Client.
 */
const DefaultClientOptions = {
  rpcAddr: 'https://api.yorkie.dev',
  syncLoopDuration: 50,
  retrySyncLoopDelay: 1000,
  reconnectStreamDelay: 1000,
  channelHeartbeatInterval: DefaultChannelHeartbeatMs,
  watchHeartbeatInterval: DefaultWatchHeartbeatMs,
  deactivateOnUnload: true,
};

/**
 * `DefaultBroadcastOptions` is the default options for broadcast.
 */
const DefaultBroadcastOptions = {
  maxRetries: Infinity,
  initialRetryInterval: 1000,
  maxBackoff: 20000,
};

/**
 * `AuthRefreshBackoff` bounds the wait between token refreshes after
 * `authTokenInjector` rejects: it starts at `initial`, doubles on each failure
 * in a row up to `max`, and each wait is jittered by ±`jitter` so clients that
 * lost their token API at the same moment do not come back at the same moment.
 */
const AuthRefreshBackoff = {
  initial: 1000,
  max: 30000,
  jitter: 0.2,
};

/**
 * `authRefreshDelay` returns the wait before the next refresh, given how many
 * refreshes have failed in a row (1 for the first failure).
 */
function authRefreshDelay(failures: number): number {
  const base = Math.min(
    AuthRefreshBackoff.initial * 2 ** (failures - 1),
    AuthRefreshBackoff.max,
  );
  const jitter = 1 + AuthRefreshBackoff.jitter * (Math.random() * 2 - 1);
  return Math.min(base * jitter, AuthRefreshBackoff.max);
}

/**
 * `tokenRetryHandled` holds the errors `Client.retryAfterTokenRefresh` has
 * already dealt with, which its caller must not pass to `handleConnectError`:
 * the injector's own rejection, which may be any error, a `ConnectError` from
 * the app's token API included, and the resend's 401, which would otherwise
 * ask the injector a second time. A rejection that is not an object cannot be
 * held, and needs no holding: `handleConnectError` ignores it.
 */
const tokenRetryHandled = new WeakSet<object>();

/**
 * `isTokenRetryHandled` reports whether `err` is in {@link tokenRetryHandled}.
 */
function isTokenRetryHandled(err: unknown): boolean {
  return typeof err === 'object' && err !== null && tokenRetryHandled.has(err);
}

/**
 * `markTokenRetryHandled` records `err` in {@link tokenRetryHandled} and
 * returns it, for the caller to throw.
 */
function markTokenRetryHandled(err: unknown): unknown {
  if (typeof err === 'object' && err !== null) {
    tokenRetryHandled.add(err);
  }
  return err;
}

/**
 * `toHeartbeatIntervalMs` converts the `watchHeartbeatInterval` option to the
 * wire value. Anything that is not a positive number asks for no heartbeats.
 * A fraction of a millisecond is rounded up rather than down, so a tiny
 * positive interval is clamped up by the server instead of reading as an
 * opt-out. A value too large for an int64 would fail every Watch request
 * at serialization, so it is capped; the server clamps it to its maximum.
 */
function toHeartbeatIntervalMs(interval: number): bigint {
  if (!(interval > 0)) {
    return 0n;
  }
  return BigInt(Math.min(Math.ceil(interval), Number.MAX_SAFE_INTEGER));
}

/**
 * `escapeNamespacePart` percent-encodes the separator (and the escape
 * character itself) so a component cannot forge one. Without it,
 * `join(a, b)` is not injective: `apiKey` and `clientKey` are taken verbatim
 * from `ClientOptions` and a docKey is caller-supplied, so a clientKey
 * containing `/` could produce the same joined string as a different
 * (apiKey, clientKey, docKey) triple — two distinct identities sharing one
 * store namespace and one session lock. Escaping `%` first keeps the encoding
 * reversible and collision-free.
 */
function escapeNamespacePart(part: string): string {
  return part.replace(/%/g, '%25').replace(/\//g, '%2F');
}

/**
 * `namespaceOf` builds the `apiKey/clientKey/docKey` identity namespace used
 * for both `DocStore` keys and the single-active-session lock name. Each
 * component is escaped, so the mapping from identity to namespace is
 * one-to-one: distinct identities can never address the same persisted
 * envelope or block each other's session lock.
 */
function namespaceOf(
  apiKey: string,
  clientKey: string,
  docKey: string,
): string {
  return (
    `${escapeNamespacePart(apiKey)}/${escapeNamespacePart(clientKey)}/` +
    escapeNamespacePart(docKey)
  );
}

/**
 * `Client` is a normal client that can communicate with the server.
 * It has documents and sends changes of the documents in local
 * to the server to synchronize with other replicas in remote.
 */
export class Client {
  private id?: ActorID;
  // actorID is the stable actor stamped into document changes. It comes from
  // `ActivateClientResponse.actor_id` (a new server), and falls back to the
  // per-session `id` against an older server that does not return it. It is
  // kept separate from `id` so RPC calls keep using the per-session client id
  // for row lookups while documents author changes under the stable actor.
  private actorID?: ActorID;
  private key: string;
  private metadata: Record<string, string>;
  private status: ClientStatus;
  private attachmentMap: Map<string, Attachment<Attachable>>;
  // `liveAttachments` holds every attachment this client created and has not
  // torn down yet, mapped to the key it was attached under. `attachmentMap`
  // keeps at most one attachment per key, so an attach that takes a key
  // another attachment already holds drops the old one out of it; teardown
  // still has to reach that one, or its watch stream and session lock outlive
  // the client. Entries are added where `attachmentMap` is written and removed
  // by `detachInternal`.
  private liveAttachments: Map<Attachment<Attachable>, string>;
  // `attachingDocs` holds keys with an in-flight attach. attachmentMap is
  // only populated after the attach round-trip resolves, so this set is
  // needed to reject a concurrent duplicate attach of the same key.
  private attachingDocs: Set<string>;
  // `keyGenerated` is true when the client key was minted for this instance
  // from the runtime's CSPRNG rather than passed in, which makes the actor
  // this client's alone. The constructor refuses to mint a key at all when
  // the CSPRNG is missing, so a generated key is always unguessable here:
  // see `claimReissue`.
  private keyGenerated: boolean;
  // `reissueClaims` maps a document key to the actor this client last
  // attached it under. See `claimReissue`.
  private reissueClaims: Map<string, ActorID>;

  private apiKey: string;
  private authTokenInjector?: (reason?: string) => Promise<string>;
  // `authRefreshFailures` counts the token refreshes that failed in a row,
  // `authRefreshRetryAt` is when the next one may run,
  // `authRefreshGeneration` numbers the injector calls, and
  // `authTokenGeneration` is the number of the call whose token is in use.
  // See `refreshAuthToken`.
  private authRefreshFailures = 0;
  private authRefreshRetryAt = 0;
  private authRefreshGeneration = 0;
  private authTokenGeneration = 0;
  private conditions: Record<ClientCondition, boolean>;
  // `syncLoopGeneration` numbers the sync loops; see `runSyncLoop`.
  private syncLoopGeneration = 0;
  private syncLoopDuration: number;
  private reconnectStreamDelay: number;
  private retrySyncLoopDelay: number;
  private channelHeartbeatInterval: number;
  private watchHeartbeatIntervalMs: bigint;
  private deactivateOnUnload: boolean;
  private store?: DocStore;
  // Per-store-key write chain that serializes `store.saveSnapshot` calls for a
  // document. Async saves (esp. IndexedDB) for the same key can otherwise
  // interleave and let an earlier save resolve after a later one, persisting
  // stale bytes. Each key's tail promise is kept here so the next save chains
  // after it; see `persistToStore`.
  private persistQueues: Map<string, Promise<void>> = new Map();
  // Per-store-key accounting for the incremental write path: how large the
  // stored snapshot is, how much has been appended since, and the highest
  // clientSeq already written. The compaction decision reads it; `append`
  // advances it. Cleared in `detachInternal`.
  private persistStates: Map<
    string,
    PersistState & {
      lastAppendedClientSeq: number;
      /** Set when an append failed. A log with a hole cannot be replayed, so
       *  the next opportunity writes a fresh snapshot instead of appending
       *  into it. */
      poisoned: boolean;
    }
  > = new Map();
  // Single-active-session guard for the offline persistence path. Only consulted
  // when `store` is set; a stable Web Locks default is created so store-backed
  // clients get multi-tab safety out of the box.
  private sessionLock: SessionLock;
  private maxPersistBytes?: number;
  // Store keys whose document exceeded the persist budget. Sticky: the latch
  // has to outlive the subscription teardown, or a write path that does not go
  // through the edit loop — a sync, a repair — keeps writing to a snapshot
  // that can never be updated again, which is a permanent divergence with no
  // route back.
  private persistDisabled: Set<string> = new Set();
  private maxPersistMillis?: number;

  private rpcClient: ConnectClient<typeof YorkieService>;
  private setAuthToken: (token: string) => void;
  private taskQueue: Array<() => Promise<any>>;
  private processing = false;
  private deactivating = false;
  private sessionGeneration = 0;

  /**
   * @param rpcAddr - the address of the RPC server.
   * @param opts - the options of the client.
   */
  constructor(opts?: ClientOptions) {
    opts = opts || DefaultClientOptions;

    const rpcAddr = opts.rpcAddr || DefaultClientOptions.rpcAddr;
    // The client key is the identity the server trusts verbatim: it derives
    // this client's actor from it, so a key another client of the project can
    // land on is a key that client can activate under. A generated one is
    // therefore only usable when `uuid` draws from the runtime's CSPRNG;
    // without Web Crypto it falls back to `Math.random`, which is guessable,
    // so refuse to mint an identity at all rather than send a weak one. Such
    // a runtime has to pass its own `key`. See `claimReissue` and
    // `util/uuid`.
    if (!opts.key && !hasStrongRandomSource()) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `the runtime has no Web Crypto, so a client key cannot be generated ` +
          `unguessably. Pass \`key\` as an opaque random value your app mints ` +
          `itself (not a user id or a device id).`,
      );
    }
    this.key = opts.key || uuid();
    // A generated key names an actor this client alone can reach, which is
    // what the pre-attach re-issue rests on; an explicit one is shared by
    // every session that passes it. See `claimReissue`.
    this.keyGenerated = !opts.key;
    this.metadata = opts.metadata || {};
    this.status = ClientStatus.Deactivated;
    this.attachmentMap = new Map();
    this.liveAttachments = new Map();
    this.attachingDocs = new Set();
    this.reissueClaims = new Map();

    // TODO(hackerwins): Consider to group the options as a single object.
    this.apiKey = opts.apiKey || '';
    this.authTokenInjector = opts.authTokenInjector;
    this.conditions = {
      [ClientCondition.SyncLoop]: false,
      [ClientCondition.WatchLoop]: false,
    };
    this.syncLoopDuration =
      opts.syncLoopDuration ?? DefaultClientOptions.syncLoopDuration;
    this.reconnectStreamDelay =
      opts.reconnectStreamDelay ?? DefaultClientOptions.reconnectStreamDelay;
    this.retrySyncLoopDelay =
      opts.retrySyncLoopDelay ?? DefaultClientOptions.retrySyncLoopDelay;
    this.channelHeartbeatInterval =
      opts.channelHeartbeatInterval ??
      DefaultClientOptions.channelHeartbeatInterval;
    this.watchHeartbeatIntervalMs = toHeartbeatIntervalMs(
      opts.watchHeartbeatInterval ??
        DefaultClientOptions.watchHeartbeatInterval,
    );
    this.store = opts.store;
    // Offline persistence needs the client to stay attached across an unload:
    // the default deactivate-on-unload would detach and reset the server
    // checkpoint, defeating a later resume. So when a store is configured,
    // default deactivateOnUnload to false unless the app set it explicitly.
    this.deactivateOnUnload =
      opts.deactivateOnUnload ??
      (this.store ? false : DefaultClientOptions.deactivateOnUnload);
    // A store with no caller-supplied key cannot survive a restart, by
    // construction: the generated key is per-instance, and it scopes both the
    // store keys and the actor the server derives. The next launch addresses a
    // fresh namespace, so it restores nothing and orphans what the last one
    // wrote — no `actor-mismatch` event fires, because the old entries are
    // never reached. Warn where the two options meet: neither is wrong alone,
    // the loss is silent, and `DocStore` has no prune to reclaim the orphans.
    if (this.store && !opts.key) {
      logger.warn(
        `[PS] c:"${this.key}" offline persistence needs a stable clientKey: ` +
          `\`store\` is set but \`key\` is not, so a random one was generated ` +
          `for this instance. The next launch addresses a different namespace, ` +
          `silently restoring nothing and stranding what this one persists. ` +
          `Pass \`key\` as an opaque random value your app mints once and ` +
          `persists across launches (not a user id or a device id).`,
      );
    }
    // Default to the Web Locks-backed guard; it is a no-op outside browsers and
    // is only consulted on the store-backed attach path below.
    this.sessionLock = opts.sessionLock ?? new WebLocksSessionLock();
    this.maxPersistBytes = opts.maxPersistBytes;
    this.maxPersistMillis = opts.maxPersistMillis;

    const { authInterceptor, setToken } = createAuthInterceptor(this.apiKey);
    this.setAuthToken = setToken;

    const transportOptions = {
      baseUrl: rpcAddr,
      interceptors: [authInterceptor, createMetricInterceptor(opts?.userAgent)],
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;

        // Whether this request must go out with `fetch`'s `keepalive` option
        // is carried on the request itself (see `keepaliveHeader`), not on a
        // field read here: connect awaits its interceptor chain before
        // calling this fetch, so a flag the caller clears once
        // `rpcClient.<rpc>()` returns is already back to false by now. Strip
        // the marker so it never reaches the server.
        let headers = init?.headers;
        let keepalive = false;
        if (headers instanceof Headers && headers.has(keepaliveHeader)) {
          keepalive = true;
          headers = new Headers(headers);
          headers.delete(keepaliveHeader);
        }
        init = init === undefined ? undefined : { ...init, headers };

        // Server-streaming RPCs (Watch/WatchDocument/WatchChannel) need the
        // caller's signal active for the response body's full lifetime so
        // user-initiated cancellation can reach the underlying connection.
        if (/\/yorkie\.v1\.YorkieService\/Watch/.test(url)) {
          return fetch(input as RequestInfo, {
            ...init,
            keepalive,
          });
        }

        // For unary RPCs, @connectrpc/connect calls AbortController.abort()
        // on its per-call signal as cleanup after the call completes — even
        // on success. In browsers that stray abort surfaces as an
        // "Uncaught (in promise) AbortError: The user aborted a request."
        // tied to the (already-finished) fetch's body stream and gets picked
        // up by global error trackers once per call. Decouple our underlying
        // fetch from the caller's signal once the response is in hand so the
        // post-success cleanup abort does not propagate. Aborts that arrive
        // before the response settles still cancel the fetch via the
        // forwarding listener.
        const callerSignal =
          init?.signal ?? (input instanceof Request ? input.signal : undefined);
        const innerAC = new AbortController();
        let onCallerAbort: (() => void) | undefined;
        if (callerSignal) {
          if (callerSignal.aborted) {
            innerAC.abort(callerSignal.reason);
          } else {
            onCallerAbort = () => innerAC.abort(callerSignal.reason);
            callerSignal.addEventListener('abort', onCallerAbort);
          }
        }
        const detach = () => {
          if (callerSignal && onCallerAbort) {
            callerSignal.removeEventListener('abort', onCallerAbort);
          }
        };

        return fetch(input as RequestInfo, {
          ...init,
          signal: innerAC.signal,
          keepalive,
        }).then(
          (res) => {
            detach();
            return res;
          },
          (err) => {
            detach();
            throw err;
          },
        );
      },
    };

    // Here we make the client itself, combining the service
    // definition with the transport.
    this.rpcClient = createConnectClient(
      YorkieService,
      opts.useGrpcWebTransport
        ? createGrpcWebTransport(transportOptions)
        : createConnectTransport(transportOptions),
    );
    this.taskQueue = [];
  }

  /**
   * `activate` activates this client. That is, it registers itself to the server
   * and receives a unique ID from the server. The given ID is used to
   * distinguish different clients.
   *
   * If `ActivateClient` is refused with `ErrUnauthenticated`, it asks
   * `authTokenInjector` for a new token and sends it once more (see
   * {@link retryAfterTokenRefresh}). A second 401, or a rejection from the
   * injector, is thrown.
   */
  public async activate(): Promise<void> {
    if (this.isActive()) {
      return Promise.resolve();
    }

    if (this.authTokenInjector) {
      let token: string;
      try {
        token = await this.authTokenInjector();
      } catch (err) {
        throw markInjectorError(err);
      }
      this.setAuthToken(token);
      this.authRefreshFailures = 0;
      this.authRefreshRetryAt = 0;
      this.authTokenGeneration = ++this.authRefreshGeneration;
    }

    return this.enqueueTask(async () => {
      try {
        const res = await this.retryAfterTokenRefresh(
          () =>
            this.rpcClient.activateClient(
              {
                clientKey: this.key,
                metadata: this.metadata,
              },
              { headers: { 'x-shard-key': `${this.apiKey}/${this.key}` } },
            ),
          // There is no session to lose yet: nothing of it is set until
          // `ActivateClient` answers, and `deactivate` returns early while
          // the client is still deactivated.
          () => {},
        );

        this.id = res.clientId;
        this.actorID = res.actorId || res.clientId;
        this.status = ClientStatus.Activated;
        this.deactivating = false;
        this.runSyncLoop();

        logger.info(`[AC] c:"${this.getKey()}" activated, id:"${this.id}"`);

        // NOTE(hackerwins): Set up beforeunload event to deactivate the client
        // when the page is being unloaded.
        if (typeof window !== 'undefined' && this.deactivateOnUnload) {
          window.addEventListener('beforeunload', () => {
            void this.deactivate({ keepalive: true }).catch((err) => {
              logger.debug(
                `[DC] c:"${this.getKey()}" beforeunload deactivate failed:`,
                err,
              );
            });
          });
        }
      } catch (err) {
        logger.error(`[AC] c:"${this.getKey()}" err :`, err);
        if (!isTokenRetryHandled(err)) {
          await this.handleConnectError(err);
        }
        throw err;
      }
    });
  }

  /**
   * `deactivate` deactivates this client.
   *
   * @param options - If keepalive is true, the client sends its requests
   * using `fetch` with the `keepalive` option enabled, so they can complete
   * even if the page is being unloaded, such as in `beforeunload` or
   * `pagehide` event listeners. See below for what is sent and when.
   * If synchronous is true, the server will wait for all pending operations to
   * complete before deactivating.
   *
   * Without `keepalive`, if the server refuses deactivation with a 401 and
   * `authTokenInjector` rejects, the client is deactivated locally anyway
   * and the injector's error is thrown.
   *
   * With `keepalive`, no response is waited for: the client tears down
   * locally right away, the returned Promise resolves, and late responses and
   * errors are dropped. A page that freezes in the back/forward cache never
   * processes a response, so waiting for one leaves the Promise pending
   * forever in Safari. If a document holds local operations the server has
   * not acknowledged, every document whose writes the server has not refused
   * is first detached with `keepalive`, carrying them, and `DeactivateClient`
   * is sent once those detaches are answered, or ten seconds later, whichever
   * comes first. A document whose last push was refused is left to
   * `DeactivateClient`, which detaches it server-side. A page that is gone by
   * then — it processes no response and runs no timer — never sends it, and
   * the server deactivates the client after its deactivate threshold.
   */
  public deactivate(
    options: DeactivateOptions = { keepalive: false, synchronous: false },
  ): Promise<void> {
    if (this.status === ClientStatus.Deactivated) {
      return Promise.resolve();
    }

    // Mark as deactivating immediately so the sync loop exits early.
    this.deactivating = true;

    if (options.keepalive) {
      return this.deactivateKeepalive(options);
    }

    const task = async () => {
      try {
        await this.rpcClient.deactivateClient(
          {
            clientId: this.id!,
            synchronous: options.synchronous,
          },
          { headers: { 'x-shard-key': `${this.apiKey}/${this.key}` } },
        );
        this.deactivateInternal();
        logger.info(`[DC] c"${this.getKey()}" deactivated`);
      } catch (err) {
        logger.error(`[DC] c:"${this.getKey()}" err :`, err);

        // NOTE(chacha912): The app deactivates to stop the retries when the
        // token can no longer be refreshed, and the auth webhook may refuse
        // `DeactivateClient` too. Stop locally then, or the loops would keep
        // resending the refused token with nothing left to stop them.
        // `deactivating` stays set until then, as after a deactivation that
        // succeeds: the sync loop exits at its next tick instead of resuming,
        // and a late first `RefreshChannel` response is dropped.
        if (
          isErrorCode(err, Code.ErrUnauthenticated) &&
          this.authTokenInjector
        ) {
          try {
            await this.refreshAuthToken(errorMetadataOf(err).reason, false);
          } catch (refreshErr) {
            this.deactivateInternal();
            throw refreshErr;
          }
          this.deactivating = false;
          throw err;
        }

        this.deactivating = false;
        await this.handleConnectError(err);
        throw err;
      }
    };

    return this.enqueueTask(task);
  }

  /**
   * `deactivateKeepalive` sends the requests that take this client off the
   * server with `keepalive` and tears the client down locally without waiting
   * for any response.
   *
   * The caller is on its way out — that is what `keepalive` is for — so a
   * response may never be processed: a page frozen in the back/forward cache
   * resumes long after, if ever, and a page that closes never does. Teardown
   * and the returned Promise therefore hang off sending, not off responses,
   * and responses are dropped. By the time one could land, the app may have
   * activated this client again, and deactivating that session or running
   * `handleConnectError`'s recovery against it would be wrong.
   */
  private deactivateKeepalive(options: DeactivateOptions): Promise<void> {
    // `DeactivateClient` carries no changes, and once the server has
    // processed it, a `DetachDocument` that lands later is refused. So when a
    // document holds operations the server has not acknowledged, every
    // document leaves first with a keepalive `DetachDocument`, and
    // `DeactivateClient` follows once those settle.
    //
    // Presence-only changes do not count: the server clears this client's
    // presence when it deactivates, so `DeactivateClient` alone, sent at once,
    // covers them.
    //
    // A document whose writes the server refuses is left to
    // `DeactivateClient`: its detach would carry the refused operations and be
    // refused too, and a detach without them could not clear its presence,
    // which only the server-side detach of a deactivation does. If the page is
    // gone before `DeactivateClient` is sent, it stays attached until
    // housekeeping deactivates the client. `syncInternal` sets the mark on
    // every push path, so a document refused through an explicit
    // `client.sync()` or in Manual mode — neither of which the sync loop
    // touches — is left out here too, rather than spending the shared
    // keepalive quota on a detach the server will refuse.
    //
    // All requests go out on the page's last turn; only `DeactivateClient`
    // waits, and that wait is bounded by `KeepaliveFlushTimeoutMs` so a
    // detach that never answers cannot hold it back for good. A page that
    // closes outright processes no response and runs no timer, so neither
    // path reaches it there; carrying the changes and the deactivation in one
    // request is the only way to close that gap, and the server has no such
    // request. Detaching every document, not only the dirty ones, keeps the
    // cost of that small: the server is left holding a client with nothing
    // attached, which its housekeeping deactivates later.
    //
    // A keepalive detach the app sent earlier is not relied on: if it fails,
    // the changes it carried would be lost. Each document gets a detach of its
    // own; the server skips changes it already took and refuses a second
    // detach of a document already detached.
    //
    // A document an offline store holds durably is left to the store: it keeps
    // the unpushed changes and the next attach resumes them, so pushing them
    // here as well would land them twice, and removing the envelope afterwards
    // would defeat the persistence the store exists for.
    //
    // Durable means a live persist entry that is not poisoned. A store being
    // configured is not enough: a first snapshot over `maxPersistBytes` /
    // `maxPersistMillis` latches persistence off for that document and installs
    // no subscription, so the store holds nothing newer than whatever an
    // earlier session left; a poisoned log has a hole an append failed to fill
    // and cannot be replayed past. Neither document has anything else to carry
    // its changes, so both flush like a document of a client with no store.
    const isPersisted = (doc: Document<unknown, any>) => {
      if (!this.store) {
        return false;
      }
      const state = this.persistStates.get(this.storeKey(doc.getKey()));
      return state !== undefined && !state.poisoned;
    };
    const docs = [...this.attachmentMap.values()].filter(
      (a): a is Attachment<Document<unknown, any>> =>
        a.resource instanceof Document &&
        !a.isPushRefused() &&
        !isPersisted(a.resource),
    );
    const dirty = (a: Attachment<Document<unknown, any>>) =>
      a.resource.hasLocalOperations();
    // Dirty documents go first: in-flight keepalive bodies share one small
    // browser quota, and theirs are the requests that must not be refused.
    const ordered = docs.some(dirty)
      ? [...docs.filter(dirty), ...docs.filter((a) => !dirty(a))]
      : [];
    const detaches: Array<Promise<unknown>> = [];
    for (const a of ordered) {
      try {
        const docKey = a.resource.getKey();
        detaches.push(
          this.detachDocument(a.resource, {
            keepalive: true,
            leaving: true,
            // A detach already under way may have minted the clear; a second
            // one is noise. Only a clear that is the last queued presence
            // change counts: `resync` marks the attachment detaching without
            // minting one, and a client's own detach does not clear presence
            // on the server.
            skipPresenceClear: a.resource.hasLocalPresenceClear(),
            // Once — and only once — the server has answered that detach,
            // what the store still holds for the document must go: the stale
            // envelope of a document persistence was latched off for, a
            // snapshot over a holed log. Both are behind the pack the detach
            // just landed, and a later attach resuming from one would re-push
            // the changes it still has queued under a checkpoint the server
            // seeds from that same envelope, landing them a second time.
            //
            // Strictly on the answer. A detach that is refused, or that never
            // answers, has taken nothing: the envelope is then the only
            // durable copy of the session, stale or holed as it may be, and
            // the next attach resuming from it is the one thing that can
            // still carry those edits. Dropping it in the turn the request
            // went out would destroy them on every offline tab close.
            onFlushed: this.store
              ? () => void this.removeFlushedEnvelope(docKey)
              : undefined,
          }),
        );
      } catch (err) {
        // Teardown below must run regardless. The document stays attached on
        // the server until `DeactivateClient` lands, or, if the page is gone
        // before it can be sent, until housekeeping deactivates the client.
        logger.debug(`[DC] c:"${this.getKey()}" keepalive detach err :`, err);
      }
    }

    const clientId = this.id!;
    let sent = false;
    const send = () => {
      if (sent) {
        return;
      }
      sent = true;
      this.sendDeactivateKeepalive(clientId, options);
    };
    if (detaches.length) {
      // A detach that never answers must not hold `DeactivateClient` back for
      // good. The wait orders the two requests on the server; it is not a
      // condition for sending. Whichever caller is still running when the
      // timer fires — an SPA unmount, a page that resumes from the
      // back/forward cache — gets its client deactivated rather than left
      // activated until the server's deactivate threshold.
      const timer = setTimeout(send, KeepaliveFlushTimeoutMs);
      // In Node (SSR, tests) the timer must not keep the process alive.
      (timer as { unref?: () => void }).unref?.();
      void Promise.allSettled(detaches).then(() => {
        clearTimeout(timer);
        send();
      });
    } else {
      send();
    }

    this.deactivateInternal();
    logger.info(`[DC] c"${this.getKey()}" deactivated`);
    return Promise.resolve();
  }

  /**
   * `sendDeactivateKeepalive` sends `DeactivateClient` with `keepalive` and
   * drops the response.
   */
  private sendDeactivateKeepalive(
    clientId: string,
    options: DeactivateOptions,
  ): void {
    try {
      this.rpcClient
        .deactivateClient(
          {
            clientId,
            synchronous: options.synchronous,
          },
          {
            headers: {
              'x-shard-key': `${this.apiKey}/${this.key}`,
              // Marks the fetch as `keepalive`. A field toggled around this
              // call would be cleared before connect's async interceptor
              // chain reached the fetch that reads it.
              [keepaliveHeader]: '1',
            },
          },
        )
        .catch((err) => {
          logger.debug(`[DC] c:"${this.getKey()}" keepalive err :`, err);
        });
    } catch (err) {
      // The request never left, e.g. the page froze first. The caller tears
      // down anyway: otherwise the Watch stream stays open and peers keep
      // seeing a client that is gone.
      logger.debug(`[DC] c:"${this.getKey()}" keepalive send err :`, err);
    }
  }

  /**
   * `has` checks if the given resource is attached to this client.
   * @param key - the key of the resource.
   * @returns true if the resource is attached to this client.
   */
  public has(key: Key): boolean {
    return this.attachmentMap.has(key);
  }

  /**
   * `attach` attaches a Document or Channel to this client.
   * Overloaded to support both types.
   */
  public attach<R, P extends Indexable>(
    resource: Document<R, P>,
    opts?: AttachOptions<R, P>,
  ): Promise<Document<R, P>>;

  /**
   * `attach` attaches the given channel to this client. The channel is
   * registered locally and the server is notified on the next RefreshChannel
   * heartbeat.
   */
  public attach(
    resource: Channel,
    opts?: AttachChannelOptions,
  ): Promise<Channel>;

  /**
   * `attach` attaches a Document or Channel to this client.
   * Overloaded to support both types.
   */
  public attach<R, P extends Indexable>(
    resource: Document<R, P> | Channel,
    opts?: AttachOptions<R, P> | AttachChannelOptions,
  ): Promise<Document<R, P> | Channel> {
    if (resource instanceof Channel) {
      return this.attachChannel(resource, opts as AttachChannelOptions);
    } else {
      return this.attachDocument(resource, opts as AttachOptions<R, P>);
    }
  }

  /**
   * `claimReissue` marks the given document key as attached under the given
   * actor and returns whether a document of that key edited before this
   * attach may re-issue its tickets to the actor.
   *
   * A re-issue keeps each ticket's lamport, which starts at 1 in every fresh
   * document, so it is sound only for an actor that has minted nothing else
   * in the document. An explicit client key gives every session of that key
   * -- a reload, another tab -- one stable actor, and a re-issued ticket
   * would equal one an earlier session's first edits carry: the server would
   * keep one of the two elements. Only a generated key makes the actor this
   * client's alone, so only then does the re-issue run; other documents keep
   * the initial actor, as before the re-issue existed.
   *
   * "Generated" also has to mean unguessable: a key from `uuid`'s
   * `Math.random` fallback can be landed on by another client of the
   * project, and the actor is derived from the key server-side, so that
   * client would share this actor exactly as a second session of an explicit
   * key does. The constructor keeps that case out of reach by refusing to
   * generate a key without the CSPRNG, so `keyGenerated` implies it.
   *
   * Within this client, a second never-synced document of a key whose actor
   * has already minted operation tickets there would mint the tickets the
   * first document pushed, so such a repeat is declined. That is what the
   * claim records, and only that: asking is free, and `markReissueClaim`
   * takes the claim where tickets naming the actor actually enter the
   * document -- at attach for a document that already carries them
   * (`Document.hasMintedOperations`), and at `detachInternal` for one that
   * minted them while attached. A plain attach of an untouched document
   * takes nothing, so the next document of that key may still re-issue.
   *
   * A taken claim is never released: an attach whose response was lost may
   * still have pushed, and a detach does not take pushed tickets back.
   */
  private claimReissue(actor: ActorID, docKey: string): boolean {
    if (!this.keyGenerated) {
      return false;
    }

    return this.reissueClaims.get(docKey) !== actor;
  }

  /**
   * `markReissueClaim` records that the given actor has minted tickets in the
   * document the given key names, so no later document of that key may
   * re-issue onto this actor. See `claimReissue`.
   */
  private markReissueClaim(actor: ActorID, docKey: string): void {
    this.reissueClaims.set(docKey, actor);
  }

  /**
   * `attach` attaches the given document to this client. It tells the server that
   * this client will synchronize the given document.
   */
  private attachDocument<R, P extends Indexable>(
    doc: Document<R, P>,
    opts: AttachOptions<R, P> = {},
  ): Promise<Document<R, P>> {
    // 01. Check if the client is ready to attach documents.
    if (!this.isActive()) {
      throw new YorkieError(
        Code.ErrClientNotActivated,
        `${this.key} is not active`,
      );
    }
    if (doc.getStatus() !== DocStatus.Detached) {
      throw new YorkieError(
        Code.ErrNotDetached,
        `${doc.getKey()} is not detached`,
      );
    }
    // Reject a duplicate attach of the same key on this client. Without this
    // guard the request reaches the server, which reports the already-attached
    // key as a misleading `ErrClientNotFound`; the SDK then deactivates the
    // whole client. `attachmentMap` covers the resolved case and
    // `attachingDocs` covers a concurrent in-flight attach.
    if (
      this.attachmentMap.has(doc.getKey()) ||
      this.attachingDocs.has(doc.getKey())
    ) {
      throw new YorkieError(
        Code.ErrAlreadyAttached,
        `${doc.getKey()} is already attached`,
      );
    }

    // Resolve the effective presence-disabled state at attach time. The
    // local option wins; absent that, the Document's seeded value (from
    // construction or a prior attach response on this instance) is used;
    // final fallback is `false`. The server is authoritative — the
    // attach response overwrites this with the fixated value — so this
    // is purely a local pre-attach decision controlling whether to push
    // the initial presence and (once the wire field lands) what to send
    // on the request.
    const resolvedDisablePresence =
      opts.disablePresence ?? doc.isPresenceDisabled() ?? false;

    // 02. Attach the document to the client.
    const syncMode = opts.syncMode ?? SyncMode.Realtime;
    if (
      opts.documentPollInterval !== undefined &&
      opts.documentPollInterval <= 0
    ) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        'documentPollInterval must be greater than 0',
      );
    }
    const pollIntervalPinned = opts.documentPollInterval !== undefined;
    const pollInterval = pollIntervalPinned
      ? opts.documentPollInterval!
      : syncMode === SyncMode.Polling
        ? DefaultDocumentPollIntervalMs
        : 0;

    // Stamp the actor once the options are known to be valid, and before any
    // local elements are rehydrated. A document edited before this attach
    // re-issues the tickets it minted under the initial actor to this one; a
    // rejected option must not have re-issued it or taken the claim. The
    // restore (which repopulates the root/changeID/pending changes under
    // their persisted actor) must run after this call; it is deferred into
    // the enqueued task because the store load is async; see the
    // `store.load` step below.
    const actor = (this.actorID ?? this.id)!;
    const reissued = doc.setActor(actor, {
      reissue: this.claimReissue(actor, doc.getKey())
        ? ReissueToken
        : undefined,
    });
    // Take the claim where the actor's lamport space in this key stops being
    // free: the re-issue just minted tickets under it, or pre-attach edits
    // the re-issue declined are about to be pushed with their `executedAt`
    // re-stamped to it. It is taken before the round trip, since an attach
    // whose response is lost may still have pushed. A document that has
    // minted nothing leaves the claim alone, so a later document of the key
    // can still re-issue; `detachInternal` takes it if this one mints while
    // attached.
    if (reissued || doc.hasMintedOperations()) {
      this.markReissueClaim(actor, doc.getKey());
    }

    // Mark the attach in flight synchronously so a concurrent duplicate
    // attach of the same key is rejected by the guard above before it is
    // enqueued. Cleared in the task's `finally`.
    this.attachingDocs.add(doc.getKey());
    // Capture before queueing: a queued attach belongs to the lifecycle in
    // which it was requested, even if another activation runs before it.
    const ownsSession = this.captureSession();
    return this.enqueueTask(async () => {
      // Set when the attach is abandoned because the session went away, so the
      // `catch` below knows the throw is not a connection error.
      let abandoned = false;
      const assertSession = () => {
        if (!ownsSession()) {
          abandoned = true;
          throw new YorkieError(
            Code.ErrClientNotActivated,
            `${this.key} lost its session while attaching ${doc.getKey()}`,
          );
        }
      };
      // Single-active-session lock, held for the attachment lifetime and
      // released either on the failure path below or by `detachInternal`. Kept
      // in this local until the attachment exists to capture it; if attach
      // throws before then, the `catch` releases it so the lock is not leaked.
      let sessionLockHandle: SessionLockHandle | undefined;
      try {
        assertSession();
        // Acquire the single-active-session guard before any restore or RPC, so
        // a second tab of the same offline-persistence client fails fast instead
        // of driving sync on a shared checkpoint. Only on the store-backed path:
        // non-store clients keep today's behavior (no guard). The Web Locks
        // default is a no-op where the runtime has no Web Locks API.
        if (this.store) {
          const lockName =
            'yorkie-session:' +
            namespaceOf(this.apiKey, this.key, doc.getKey());
          sessionLockHandle = await acquireSessionLock(
            this.sessionLock,
            lockName,
            doc.getKey(),
          );
        }

        // `attachOnce` runs the restore + attach RPC + apply-response sequence.
        // It is a closure so the store-backed path can retry it once as a
        // fresh (non-restored) attach after an `ErrEpochMismatch` re-anchor.
        // `reanchor` skips the store restore and clears any state the caller
        // reset, so the pack presents an initial checkpoint/epoch and the
        // server sends the current snapshot.
        const attachOnce = async (reanchor: boolean) => {
          assertSession();
          // Restore any persisted offline state before building the attach
          // pack. The actor was already stamped above, so rehydrating here
          // respects the actor-set-before-elements ordering. `createChangePack`
          // reads `doc.checkpoint`, so the restored (non-zero) checkpoint flows
          // straight into the attach ChangePack; the server (Q3) seeds the
          // client's document sequence from it instead of 0 and re-accepts the
          // re-pushed local changes.
          let restored = false;
          if (this.store && !reanchor) {
            // A flaky store must not abort attach: on a load/restore failure,
            // fall back to a fresh (unrestored) attach instead of throwing out
            // of attach. `restoreFromBytes` also throws on an actor mismatch
            // (store reused under a different clientKey); that is genuine data
            // loss, so surface it and clear the stale entry rather than
            // divergently restoring.
            let bytes: Uint8Array | undefined;
            let storedMeta: Uint8Array | undefined;
            let storedChanges: Array<StoredChange> = [];
            try {
              const stored = await this.store.load(this.storeKey(doc.getKey()));
              bytes = stored?.snapshot;
              storedMeta = stored?.meta;
              storedChanges = stored?.changes ?? [];
            } catch (err) {
              logger.warn(
                `[AD] c:"${this.getKey()}" d:"${doc.getKey()}" store load ` +
                  `failed; falling back to a fresh attach:`,
                err,
              );
              bytes = undefined;
            }
            if (bytes) {
              try {
                doc.restoreFromBytes(bytes);
                // Replay the log written after the snapshot. Anything at or
                // below what the snapshot already carries is dropped rather
                // than replayed: a compaction that wrote the snapshot without
                // its log clear being observed would otherwise apply those
                // changes a second time.
                // Two watermarks, because the log answers two questions.
                //
                // The *snapshot* watermark says which entries the snapshot
                // already contains, so everything above it must be replayed to
                // bring the root forward. It is read before the meta header is
                // applied, since meta describes the server's position and not
                // the snapshot's contents.
                //
                // The *ack* watermark says which of those the server has
                // already taken, so only entries above it are queued for push.
                //
                // The `max` here is a guard rather than a live branch: a
                // document's pending queue only ever holds changes above its
                // checkpoint (an ack removes them), so the carried value leads
                // whenever the queue is non-empty. It was load-bearing while
                // `saveMeta` trimmed the log and a snapshot's queue could go
                // stale against an advancing checkpoint; that state is now
                // unreachable. Kept because the ordering it asserts is what
                // makes the two-watermark split correct, and a future change
                // that reintroduces trimming would need it again.
                //
                // The envelope's own counter joins the max, because it is the
                // highest `clientSeq` this client has MINTED — and a minted
                // sequence is never replayable, whether the snapshot contains
                // it or it was lost. It normally ties the other two (the
                // counter equals the last pending entry, or the checkpoint
                // when the queue is empty), so it only leads for a base this
                // very branch rewrote: a repair persists the snapshot with the
                // acked counter carried forward, deliberately ahead of the
                // snapshot's checkpoint. Without it, the next edit appended
                // after such a repair starts above `watermark + 1` and the
                // contiguity guard below discards it.
                const carried = doc.getPendingChangesAfter(0);
                const snapshotWatermark = Math.max(
                  carried.length ? carried[carried.length - 1].clientSeq : 0,
                  doc.getCheckpoint().getClientSeq(),
                  doc.getChangeID().getClientSeq(),
                );
                if (storedMeta) {
                  doc.restoreMetaFromBytes(storedMeta);
                }
                const ackedWatermark = doc.getCheckpoint().getClientSeq();
                const watermark = snapshotWatermark;
                const fresh = storedChanges.filter(
                  (change) => change.clientSeq > watermark,
                );
                // The header is only trustworthy as far as the log backs it.
                // If the entries between the snapshot and the acked checkpoint
                // are missing — an evicting store, a partial quota failure, a
                // lossy backend — then restoring with that header yields a root
                // without those changes and a checkpoint that stops the server
                // from ever resending them. An empty log is the same case, and
                // it used to skip validation entirely.
                //
                // The counter is the second position meta carries, and the log
                // has to reach *it*, not merely the checkpoint. The two differ
                // whenever an edit is minted while a sync is in flight: the
                // response acks N while meta records a counter of N+1. Losing
                // only that trailing entry leaves the log reaching N — enough
                // to satisfy the checkpoint — while `restoreAppendedChanges`
                // keeps the counter at N+1 over a root that holds N. The next
                // edit then mints N+2, a gap the server rejects on every push
                // from then on. That is not `ErrEpochMismatch`, so nothing
                // re-anchors and the document never syncs again.
                //
                // Read after the header is applied, so it is meta's counter
                // rather than the snapshot's. With meta absent it cannot trip:
                // the snapshot's own counter is already folded into
                // `snapshotWatermark` above, so `headerWatermark` never leads
                // the watermark the log is measured against.
                const headerWatermark = Math.max(
                  ackedWatermark,
                  doc.getChangeID().getClientSeq(),
                );
                const lastReplayable = fresh.length
                  ? fresh[fresh.length - 1].clientSeq
                  : watermark;
                const backsTheHeader = lastReplayable >= headerWatermark;
                if (fresh.length || !backsTheHeader) {
                  // The run has to be contiguous. A hole — a failed append —
                  // cannot be pushed, because the server rejects a clientSeq
                  // gap, so replaying it would produce a document that never
                  // syncs again. Report the loss and keep the snapshot.
                  const contiguous = fresh.every(
                    (change, i) =>
                      i === 0 ||
                      change.clientSeq === fresh[i - 1].clientSeq + 1,
                  );
                  // Parsed in its own try: a corrupt *log* entry says nothing
                  // about the snapshot, and letting it reach the outer handler
                  // would report `restore-failed` and delete a snapshot that
                  // restored perfectly well.
                  let structs: Array<ChangeStruct<P>> | undefined;
                  try {
                    structs = fresh.map(
                      (change) =>
                        JSON.parse(
                          textDecoder.decode(change.bytes),
                        ) as ChangeStruct<P>,
                    );
                  } catch (parseErr) {
                    logger.warn(
                      `[AD] c:"${this.getKey()}" d:"${doc.getKey()}" ` +
                        `persisted change log is undecodable; keeping the ` +
                        `snapshot:`,
                      parseErr,
                    );
                  }
                  if (
                    !structs ||
                    !backsTheHeader ||
                    !contiguous ||
                    (fresh.length && fresh[0].clientSeq !== watermark + 1)
                  ) {
                    // Reported rather than thrown, because what is lost here is
                    // the *log*, not the envelope — and the event exists to say
                    // what was lost. Routing this through the generic restore
                    // failure would hand the app the snapshot's pending changes
                    // (often none) and call it an actor mismatch.
                    logger.warn(
                      `[AD] c:"${this.getKey()}" d:"${doc.getKey()}" ` +
                        `persisted change log is not contiguous from ` +
                        `clientSeq ${watermark + 1}; keeping the snapshot`,
                    );
                    this.emitLocalChangesDropped(
                      doc,
                      'log-discontinuity',
                      structs ?? [],
                    );
                    // Undo the header. It described a position the log cannot
                    // back, so keeping it would leave the document claiming
                    // content its root does not have — and the server would
                    // never resend it. Re-restoring from the snapshot bytes
                    // returns checkpoint, changeID and epoch to what the
                    // snapshot itself carries, which the server *can* resume
                    // from.
                    doc.restoreFromBytes(bytes);
                    // ...except the counter, which is not a claim about
                    // content. The header's *checkpoint* names sequences the
                    // server has already taken, and the snapshot's counter can
                    // be below it: a snapshot at counter 3 under a header that
                    // acked 7. Minting 4..7 again gets them skipped as
                    // duplicates on push, and the next ack — whose clientSeq
                    // covers them — drops them from `localChanges` as pushed.
                    // New edits lost with no event, which is the one outcome
                    // this whole branch exists to avoid.
                    //
                    // The acked checkpoint, not the header's counter. The
                    // server validates continuity from the position it holds,
                    // so the next change has to be its clientSeq plus one; the
                    // counter can lead that (an edit minted while a sync was in
                    // flight), and it is exactly the entry that lead came from
                    // that the log has lost. Resuming at the counter would mint
                    // past the server's position and wedge every later push on
                    // `ErrInvalidClientSeq`.
                    doc.advanceClientSeqTo(ackedWatermark);
                    // Rewrite the base from the *repaired* document, which
                    // clears the log with it. Re-serializing rather than
                    // writing `bytes` straight back is what makes the counter
                    // correction survive: `saveSnapshot` drops the meta blob
                    // that held the acked position, and the original envelope's
                    // `changeID` still carries the snapshot's pre-ack counter —
                    // so persisting it would reproduce this very repair (and
                    // its silent clientSeq reuse) on the next reload.
                    //
                    // Re-serializing cannot smuggle the rejected header back
                    // in. `restoreFromBytes` just above returned root,
                    // presences, checkpoint, epoch, docID and the pending queue
                    // to what the snapshot carries, so `toBytes` re-emits that
                    // same envelope; the counter is the one field that differs,
                    // and advancing it is the whole point. Removing the entry
                    // instead would discard a snapshot that restored perfectly
                    // well.
                    this.persistToStore(
                      this.storeKey(doc.getKey()),
                      doc.toBytes(),
                      (err) =>
                        logger.error(
                          `[PS] c:"${this.getKey()}" d:"${doc.getKey()}" ` +
                            `log-discontinuity rebase failed:`,
                          err,
                        ),
                    );
                  } else {
                    doc.restoreAppendedChanges(structs, ackedWatermark);
                  }
                }
                restored = true;
              } catch (err) {
                // A persisted envelope that cannot be safely restored is
                // unusable and MUST never abort attach or poison every future
                // one. Two failure classes are handled the same way:
                //   - actor mismatch (a YorkieError: store reused under a
                //     different clientKey) — restoring would diverge the CRDT;
                //   - any other failure (a native error such as a SyntaxError
                //     from a corrupt/truncated envelope, or a
                //     `ChangeApplyError` from a log entry that will not
                //     replay) — the persisted state cannot be reconstructed.
                // `ChangeApplyError` is excluded from the first class
                // explicitly: it is a `YorkieError`, but a change that fails
                // to apply says nothing about client identity.
                // In both cases emit an app-visible data-loss event with
                // whatever pending changes are recoverable, clear the stale
                // entry, and fall through to a fresh attach. Treating a native
                // decode error as unusable (rather than rethrowing) is what
                // keeps a single poisoned store entry from failing every later
                // attach.
                const reason: LocalChangesDroppedReason =
                  err instanceof YorkieError &&
                  !(err instanceof ChangeApplyError)
                    ? 'actor-mismatch'
                    : 'restore-failed';
                logger.warn(
                  `[AD] c:"${this.getKey()}" d:"${doc.getKey()}" ` +
                    `persisted state unusable (${reason}); dropping stale ` +
                    `edits:`,
                  err,
                );
                let dropped: Array<ChangeStruct<P>> = [];
                try {
                  dropped = Document.fromBytes<R, P>(
                    doc.getKey(),
                    bytes,
                  ).getPendingChangeStructs();
                } catch {
                  // The envelope itself may be undecodable; recover nothing.
                  dropped = [];
                }
                this.emitLocalChangesDropped(doc, reason, dropped);
                await this.removeFromStore(doc.getKey());
              }
            }
          }

          // Seed the initial presence after restore so it is not overwritten by
          // the rehydrated presences map. Skipped when presence is disabled.
          // When restoring, the presence map already came back from storage, so
          // adding an initial-presence change here would append a spurious
          // local change.
          if (!resolvedDisablePresence && !restored) {
            doc.update((_, p) => p.set(opts.initialPresence || {}));
          }

          // Snapshot the pre-attach state used by the Tier-3 silent-purge
          // guard: the docID persisted with the restored envelope and whether
          // the local snapshot is non-empty. Captured before `applyChangePack`
          // overwrites the checkpoint/root with the server's response.
          const persistedDocID = doc.getDocID();
          const hadLocalState =
            restored && doc.getCheckpoint().getServerSeq() > 0n;
          const persistedPending = restored
            ? doc.getPendingChangeStructs()
            : [];

          // A restored queue can still hold presence patches minted in an
          // earlier session, and this attach is the request they ride out on,
          // so it needs the presence-base fallback as much as a sync does.
          assertSession();
          const res = await this.retryAfterTokenRefresh(
            () =>
              this.pushWithPresenceBase(
                doc,
                () => converter.toChangePack(doc.createChangePack()),
                (changePack) =>
                  this.rpcClient.attachDocument(
                    {
                      clientId: this.id!,
                      changePack,
                      schemaKey: opts.schema,
                      disableGc: opts.disableGC ?? false,
                      disablePresence: resolvedDisablePresence,
                    },
                    {
                      headers: {
                        'x-shard-key': `${this.apiKey}/${doc.getKey()}`,
                      },
                    },
                  ),
              ),
            assertSession,
          );

          assertSession();

          const maxSize = res.maxSizePerDocument ?? 0;
          if (maxSize > 0) {
            doc.setMaxSizePerDocument(res.maxSizePerDocument);
          }
          if (res.schemaRules.length > 0) {
            doc.setSchemaRules(converter.fromSchemaRules(res.schemaRules));
          }

          // Tier-3 silent-purge guard: if the server GC'd/deleted the document
          // while this client was offline, attach mints a fresh empty doc with
          // a new documentId and a server sequence back at 0. Restoring the
          // local snapshot on top would present un-pushed edits against an
          // unrelated document. Detect it by comparing the returned documentId
          // against the persisted one, or a serverSeq that regressed to 0 while
          // the local snapshot was non-empty, and surface an app-visible
          // data-loss event carrying the dropped edits before clearing the
          // stale entry and attaching fresh.
          if (this.store && restored) {
            const serverSeq = res.changePack?.checkpoint?.serverSeq ?? 0n;
            const idChanged =
              persistedDocID !== '' && res.documentId !== persistedDocID;
            const seqRegressed = hadLocalState && serverSeq === 0n;
            if (idChanged || seqRegressed) {
              logger.warn(
                `[AD] c:"${this.getKey()}" d:"${doc.getKey()}" server ` +
                  `purged the document (docID or serverSeq reset); dropping ` +
                  `persisted offline state`,
              );
              this.emitLocalChangesDropped(
                doc,
                'document-purged',
                persistedPending,
              );
              await this.removeFromStore(doc.getKey());
              doc.resetForReanchor();
              doc.setActor((this.actorID ?? this.id)!);
              doc.setDisableGC(opts.disableGC ?? false);
              doc.setDisablePresence(res.disablePresence);
              doc.applyChangePack(converter.fromChangePack<P>(res.changePack!));
              doc.setDocID(res.documentId);
              return res;
            }
          }

          const pack = converter.fromChangePack<P>(res.changePack!);
          // Record the opt-out decision before applying the attach response
          // so the first applyChangePack already routes remote changes
          // through the lamport-only sync path.
          doc.setDisableGC(opts.disableGC ?? false);
          doc.setDisablePresence(res.disablePresence);
          doc.applyChangePack(pack);
          // Record the server-assigned document id so the next persisted
          // envelope carries it for the Tier-3 guard on a later restore.
          doc.setDocID(res.documentId);
          return res;
        };

        let res;
        try {
          res = await attachOnce(false);
        } catch (err) {
          // Store-backed re-anchor: a resume attach that presents a persisted
          // (stale) checkpoint/epoch is rejected with `ErrEpochMismatch` when
          // the document was force-compacted while this client was offline.
          // The persisted entry is unusable, so drop it, reset the document to
          // a fresh state (re-stamping the actor, since reset clears changeID),
          // and retry a clean attach — the server re-anchors us from the
          // current snapshot. Gated to the store path so non-store clients keep
          // today's app-driven `epoch-mismatch` behavior.
          //
          // Data loss is not silent: before discarding, capture the un-pushed
          // local changes and emit an app-visible `LocalChangesDropped` event
          // carrying them, so the app can react/re-apply. Replaying them on top
          // of the re-anchored (compacted) state is a follow-up enhancement.
          if (this.store && isErrorCode(err, Code.ErrEpochMismatch)) {
            logger.warn(
              `[AD] c:"${this.getKey()}" d:"${doc.getKey()}" stale epoch on ` +
                `resume; clearing persisted state and re-anchoring`,
            );
            const dropped = doc.getPendingChangeStructs();
            this.emitLocalChangesDropped(doc, 'epoch-reanchor', dropped);
            await this.removeFromStore(doc.getKey());
            doc.resetForReanchor();
            doc.setActor((this.actorID ?? this.id)!);
            res = await attachOnce(true);
          } else {
            throw err;
          }
        }

        if (doc.getStatus() === DocStatus.Removed) {
          // The document was already removed server-side, so no Attachment is
          // created here and nothing will ever call `detachInternal` to release
          // the session lock. Release it now before the early return, otherwise
          // the lock leaks and every later attach of this doc key fails fast.
          sessionLockHandle?.release();
          return doc;
        }

        // The client may have been torn down while the round trip was in
        // flight: a `keepalive` deactivate runs `deactivateInternal` in the
        // same tick, without passing through the task queue. Registering the
        // attachment now would put it — and the watch stream opened below —
        // on a Deactivated client, where nothing will ever detach it. The
        // same holds if the client was activated again meanwhile: this attach
        // was made under the previous `clientId`, so the server never
        // associated it with the live session.
        assertSession();

        const attachment = new Attachment(
          (err) => this.loopRetryDelay(err, this.reconnectStreamDelay),
          doc,
          res.documentId,
          syncMode,
          pollInterval,
          pollIntervalPinned,
          opts.disableGC ?? false,
          res.disablePresence,
        );
        // Hand the held session lock to the attachment so `detachInternal`
        // releases it on detach/deactivate, freeing a later tab to take over.
        attachment.sessionLockHandle = sessionLockHandle;
        this.attachmentMap.set(doc.getKey(), attachment);
        this.liveAttachments.set(attachment, doc.getKey());
        // Status subscribers can synchronously deactivate the client. Make
        // the attachment visible to teardown before notifying them.
        doc.applyStatus(DocStatus.Attached);
        assertSession();

        // Persist incrementally: one snapshot established here, then one
        // appended change per local mutation. Re-serializing the document on
        // every edit costs time proportional to the document — and a document
        // is at its largest while being edited — whereas a change is a few
        // hundred bytes regardless of size.
        //
        // The unsubscribe is captured on the attachment so `detachInternal` can
        // tear it down and re-attaches do not accumulate handlers. Errors are
        // logged, not thrown, so a failing store never breaks the editing path.
        //
        // Observe the local queue directly. Public events do not cover every
        // queued change: presence.clear() and a failed detach can consume a
        // clientSeq without emitting one. Presence-only undo/redo and operations
        // with empty OpInfo must also reach the log. The internal signal runs
        // after the document commits its state, before public callbacks can
        // start a sync and remove pending changes. Remote changes do not signal.
        //
        // The post-sync checkpoint is written separately in `syncInternal` as
        // `meta`: an ack-only push emits no Remote/Snapshot event, so it cannot
        // be captured here.
        if (this.store) {
          const storeKey = this.storeKey(doc.getKey());
          const onError = (err: unknown) =>
            logger.error(
              `[PS] c:"${this.getKey()}" persist d:"${doc.getKey()}" failed:`,
              err,
            );

          // Establish the base the log appends to.
          //
          // The watermark is the highest `clientSeq` the snapshot *already
          // carries*, not the checkpoint. `toBytes` bundles the pending queue
          // into its envelope, so anything un-pushed at this moment is inside
          // the snapshot; appending it again would restore it twice — once
          // from the envelope, once from the log.
          // Over budget on the very first write means no persist subscription
          // is installed at all, rather than one that latches itself off on the
          // next edit. `snapshotWithinBudget` has already published the event.
          const snapshot = this.snapshotWithinBudget(doc, storeKey);
          const carried = doc.getPendingChangesAfter(0);
          if (snapshot) {
            this.persistStates.set(storeKey, {
              snapshotBytes: snapshot.length,
              logBytes: 0,
              changeCount: 0,
              lastAppendedClientSeq: carried.length
                ? carried[carried.length - 1].clientSeq
                : doc.getCheckpoint().getClientSeq(),
              poisoned: false,
            });
            // A failed base write must not leave the client appending into a
            // void: `appendChange` on a key with no entry is a silent success
            // in both shipped stores, so nothing would be persisted and nothing
            // would say so. Poisoning routes the next edit through a fresh
            // snapshot, which is the same repair a failed append takes.
            this.persistSnapshotOrPoison(storeKey, snapshot, onError);

            const append = () => {
              const state = this.persistStates.get(storeKey);
              if (!state) {
                return;
              }
              // Capture all changes after the durable watermark, not just
              // the change that triggered the internal notification.
              // A previous append failed, so the log has a hole and cannot be
              // replayed. Writing a snapshot loses nothing — it embeds the whole
              // pending queue — while appending into a holed log would lose the
              // entire offline session at restore.
              if (state.poisoned) {
                const repaired = this.snapshotWithinBudget(doc, storeKey);
                if (!repaired) {
                  return;
                }
                state.snapshotBytes = repaired.length;
                state.logBytes = 0;
                state.changeCount = 0;
                state.poisoned = false;
                state.lastAppendedClientSeq = doc
                  .getPendingChangesAfter(0)
                  .reduce(
                    (max, p) => Math.max(max, p.clientSeq),
                    doc.getCheckpoint().getClientSeq(),
                  );
                this.persistSnapshotOrPoison(storeKey, repaired, onError);
                return;
              }

              const pending = doc.getPendingChangesAfter(
                state.lastAppendedClientSeq,
              );
              for (const { clientSeq, struct } of pending) {
                const bytes = textEncoder.encode(JSON.stringify(struct));
                state.lastAppendedClientSeq = clientSeq;
                state.logBytes += bytes.length;
                state.changeCount += 1;
                this.appendToStore(storeKey, { clientSeq, bytes }, (err) => {
                  state.poisoned = true;
                  onError(err);
                });
              }

              if (shouldCompact(state)) {
                const compacted = this.snapshotWithinBudget(doc, storeKey);
                if (!compacted) {
                  return;
                }
                state.snapshotBytes = compacted.length;
                state.logBytes = 0;
                state.changeCount = 0;
                this.persistSnapshotOrPoison(storeKey, compacted, onError);
              }
            };

            attachment.unsubscribePersist =
              doc.subscribeLocalChangesInternal(append);
          }
        }

        if (syncMode !== SyncMode.Manual && syncMode !== SyncMode.Polling) {
          await this.runWatchLoop(doc.getKey());
        }
        assertSession();

        logger.info(`[AD] c:"${this.getKey()}" attaches d:"${doc.getKey()}"`);

        const crdtObject = doc.getRootObject();
        if (opts.initialRoot) {
          const initialRoot = opts.initialRoot;
          doc.update((root) => {
            for (const [k, v] of Object.entries(initialRoot)) {
              if (!crdtObject.has(k)) {
                const key = k as keyof R;
                root[key] = v as any;
              }
            }
          });
        }

        // Clear undo/redo stacks so that initialRoot setup operations
        // are not reachable via undo.
        doc.clearHistory();

        return doc;
      } catch (err) {
        // Release the session lock on any failure so the guard is not leaked
        // and a later attach (this or another tab) can acquire it. Release is
        // idempotent, so this is safe even if `detachInternal` also runs.
        sessionLockHandle?.release();
        logger.error(`[AD] c:"${this.getKey()}" err :`, err);
        // An abandoned attach is a local lifecycle cancellation, not a
        // server error requiring connection recovery.
        if (!abandoned && !isTokenRetryHandled(err)) {
          await this.handleConnectError(err, false, ownsSession);
        }
        throw err;
      } finally {
        this.attachingDocs.delete(doc.getKey());
      }
    });
  }

  /**
   * `detach` detaches a Document or Channel from this client.
   * Overloaded to support both types.
   */
  public detach<R, P extends Indexable>(
    resource: Document<R, P>,
    opts?: {
      keepalive?: boolean;
    },
  ): Promise<Document<R, P>>;

  /**
   * `detach` detaches the given channel from this client. The detach is a
   * local cleanup; the server reclaims the session via TTL when heartbeats
   * stop.
   */
  public detach(resource: Channel): Promise<Channel>;

  /**
   * `detach` detaches a Document or Channel from this client.
   */
  public detach(resource: any, opts?: any): Promise<any> {
    if (resource instanceof Channel) {
      return this.detachChannel(resource);
    } else {
      return this.detachDocument(resource, opts);
    }
  }

  /**
   * `detach` detaches the given document from this client. It tells the
   * server that this client will no longer synchronize the given document.
   *
   * To collect garbage things like CRDT tombstones left on the document, all
   * the changes should be applied to other replicas before GC time. For this,
   * if the document is no longer used by this client, it should be detached.
   *
   * `skipPresenceClear` suppresses the presence-clear change the detach
   * normally mints. It exists for `resync`, whose whole premise is that this
   * client may mint no further change: the server is refusing its writes, and
   * the discarded queue has left a `clientSeq` hole that any new change would
   * present. The server does not clear presence on a client's own detach
   * (only the server-side detach of a deactivation does), so the presence
   * stays stored in the document until this client puts a new one on its
   * next attach.
   */
  private detachDocument<R, P extends Indexable>(
    doc: Document<R, P>,
    opts: {
      keepalive?: boolean;
      skipPresenceClear?: boolean;
      /**
       * Set by `deactivateKeepalive`, which tears the session down right
       * after this call returns: the request has to leave in this turn, and
       * nothing but the push ack is taken from its response.
       */
      leaving?: boolean;
      /**
       * Called when a `leaving` detach has been answered, which is the only
       * place that is known: the returned Promise resolves either way, since
       * the session is gone by the time an error arrives and the catch below
       * cannot tell the caller anything it still owns.
       */
      onFlushed?: () => void;
    } = { keepalive: false },
  ): Promise<Document<R, P>> {
    if (!this.isActive()) {
      throw new YorkieError(
        Code.ErrClientNotActivated,
        `${this.key} is not active`,
      );
    }
    const attachment = this.attachmentMap.get(doc.getKey());
    if (!attachment) {
      throw new YorkieError(
        Code.ErrNotAttached,
        `${doc.getKey()} is not attached`,
      );
    }
    // The presence clear is a change this document may not be in a position to
    // mint: inside the re-anchor window `resync` opens, `update` refuses with
    // `ErrRefused`, and that would come straight back out of `detach` — before
    // any task is enqueued, so synchronously, at call sites that have nowhere
    // to put it (React's unmount cleanup calls `client.detach` unguarded). The
    // server does not clear presence on a client's own detach, so a skipped
    // clear leaves the presence stored in the document; that is still better
    // than failing the detach over it. So skip it when it cannot be minted.
    if (!opts.skipPresenceClear && doc.isMintable()) {
      doc.update((_, p) => p.clear());
    }

    // Mark as detaching immediately so the sync loop skips this document.
    attachment.markDetaching();

    const task = async () => {
      // Captured before the round trip so a late `ErrClientNotFound` cannot
      // deactivate a session that replaced this one. See `captureSession`.
      const ownsSession = this.captureSession();
      const ownsAttachment = () =>
        ownsSession() && this.attachmentMap.get(doc.getKey()) === attachment;
      const clientId = this.id!;
      try {
        // Wait for any in-progress sync to finish before detaching. A leaving
        // detach does not: it must put its request out in this same turn,
        // before `deactivateKeepalive` tears the session down, and an
        // in-flight PushPull may never answer on a page that is going away.
        // Its pack carries every unacked change and the server skips the ones
        // it has already taken: PushPull and DetachDocument take the same
        // per-client document lock there, so the two are never applied at
        // once. Of its response, which could pull the same remote changes
        // again, nothing but the push ack is taken.
        if (!opts.leaving) {
          await attachment.waitForSyncComplete();
          if (!ownsAttachment()) {
            return doc;
          }
        }

        // What a leaving detach's ack may apply to: the checkpoint the pack
        // was built on. See the reconciliation below.
        const sentFrom = doc.getCheckpoint();
        const res = await this.pushWithPresenceBase(
          doc,
          () => {
            // A keepalive detach carries its presence in full, so the server
            // cannot refuse it for want of a presence base: the resend that
            // answers that refusal would come after teardown, if at all.
            if (opts.keepalive) {
              doc.restorePresencePatches();
            }
            return converter.toChangePack(doc.createChangePack());
          },
          (changePack) =>
            this.rpcClient.detachDocument(
              {
                clientId,
                documentId: attachment.resourceID,
                changePack,
              },
              {
                headers: {
                  'x-shard-key': `${this.apiKey}/${doc.getKey()}`,
                  ...(opts.keepalive ? { [keepaliveHeader]: '1' } : {}),
                },
              },
            ),
        );

        if (opts.leaving) {
          // `deactivateKeepalive` tore the session down in the turn that
          // issued this request, so `ownsAttachment` is false and the
          // reconciliation below is skipped. The push itself did land,
          // though, and changes left queued would be pushed again by a
          // re-attach of this very document — under a different client, so
          // the server takes them as new content rather than skipping them by
          // `clientSeq`: the same edits land twice. Take the push ack, and drop
          // the pack's remote state, as documented above.
          //
          // The ack is guarded on nothing having taken the document over
          // since: it needs the checkpoint the pack was built on. An attach or
          // a re-anchor moves it, and a re-anchor restarts `clientSeq`, so the
          // ack would drop changes this request never carried. (A store-backed
          // client sends one only for a document its store does not hold
          // durably, whose envelope `deactivateKeepalive` drops once this
          // answer says the push landed.)
          const pack = converter.fromChangePack<P>(res.changePack!);
          if (
            doc.getStatus() !== DocStatus.Attached &&
            doc.getCheckpoint().equals(sentFrom)
          ) {
            doc.acknowledgePushedChanges(pack);
          }
          // The server has the changes this request carried. Only now may
          // anything that was carrying them in its place be dropped.
          opts.onFlushed?.();
          logger.info(`[DD] c:"${this.getKey()}" left d:"${doc.getKey()}"`);
          return doc;
        }

        if (!ownsAttachment()) {
          return doc;
        }
        const pack = converter.fromChangePack<P>(res.changePack!);
        doc.applyChangePack(pack);

        if (doc.getStatus() !== DocStatus.Removed) {
          doc.applyStatus(DocStatus.Detached);
        }

        this.detachInternal(doc.getKey());
        // A detached document has no owner for its offline state, and leaving
        // the entry makes the *next* attach in this session present a resume
        // the server refuses for a row it just detached — which surfaces as
        // `document already detached` rather than as anything about storage.
        await this.removeFromStore(doc.getKey());
        logger.info(`[DD] c:"${this.getKey()}" detaches d:"${doc.getKey()}"`);
        return doc;
      } catch (err) {
        if (!ownsAttachment()) {
          return doc;
        }
        logger.error(`[DD] c:"${this.getKey()}" err :`, err);
        attachment.resetDetaching();
        await this.handleConnectError(err, false, ownsSession);
        throw err;
      }
    };

    // The keepalive detach runs outside the queue: the caller is on its way
    // out and a queued task would not get its turn. The request carries
    // `keepaliveHeader`, so the transport sets `keepalive` on the fetch it
    // actually issues.
    if (opts.keepalive) {
      return task();
    }

    return this.enqueueTask(task);
  }

  /**
   * `resync` recovers a document whose local writes the server has refused
   * (`ErrPermissionDenied` from PushPull — an owner locked the document, this
   * member was downgraded to read-only, a share link was revoked), without
   * forcing the app to throw the client and the `Document` away.
   *
   * The refused changes cannot simply be left queued: push and pull share one
   * RPC, so every later sync re-sends them, is denied again, and the client
   * stops receiving other peers' changes too. Nor can they be undone in place —
   * they are already applied to `root` and there is no server-confirmed copy to
   * fall back on. So recovery re-anchors on the server state:
   *
   * 1. wait for any in-flight sync, then take the un-pushed changes out of the
   *    queue and keep them for the caller,
   * 2. detach — with the queue empty, and the presence clear a detach usually
   *    mints suppressed, the pack carries no changes at all, so a webhook that
   *    refuses this client's writes has nothing left to refuse and the counter
   *    never has to be rewound over sequences the server may already hold,
   * 3. `resetForReanchor()`, and
   * 4. attach the **same** `Document` instance again, under the sync mode it
   *    had, so the server snapshot arrives through the usual events, and
   *    restart the sync loop that the denial stopped.
   *
   * Keeping the instance is the point: the app's subscriptions and the editor
   * bound to the document survive, where re-creating the client remounts them.
   * It also means the app can still call `Document.update` while steps 1–4 are
   * in flight, and between the discard and the re-anchor the change queue has
   * a `clientSeq` hole no new change may be minted over. So the discard
   * suspends minting for exactly that span: `update` and undo/redo throw
   * `ErrRefused` until step 3 (or the rollback below) lifts it, instead of the
   * edit wedging the detach with `ErrInvalidClientSeq` or being wiped by
   * `resetForReanchor` with nothing reported. An edit that lands before step 1
   * is simply part of the discarded set and reported with the rest.
   *
   * Returns the discarded changes so the app can report them ("N edits were not
   * saved"). Re-applying them is deliberately not the default — the server
   * refused them.
   *
   * Failure is accounted for rather than left half-done. If the detach is
   * itself refused, the queue is handed back and the document is left attached
   * exactly as it was, so the call can be retried. Once the detach has gone
   * through the changes are gone for good, so they are published as a
   * `local-changes-dropped` event at that moment — before the re-attach, which
   * is the one step that can still fail with the edits already discarded. An
   * app that only listens to that event therefore sees the loss on every path
   * that loses something.
   */
  public async resync<R, P extends Indexable>(
    doc: Document<R, P>,
    opts: ResyncOptions<P>,
  ): Promise<Array<ChangeStruct<P>>> {
    if (!this.isActive()) {
      throw new YorkieError(
        Code.ErrClientNotActivated,
        `${this.key} is not active`,
      );
    }

    const attachment = this.attachmentMap.get(doc.getKey()) as
      | Attachment<Document<R, P>>
      | undefined;
    if (!attachment) {
      throw new YorkieError(
        Code.ErrNotAttached,
        `${doc.getKey()} is not attached`,
      );
    }

    // Only the discarding form exists today. Requiring it explicitly keeps the
    // data loss at the call site rather than in the default.
    if (!opts?.discardLocalChanges) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        'resync requires discardLocalChanges: true',
      );
    }

    // Preserve how the document was attached, so recovery is invisible to the
    // app beyond the re-anchor itself. Presence is carried over too — the
    // cursor the user is still holding is not part of what the server refused.
    const syncMode = attachment.syncMode;
    const disableGC = attachment.disableGC;
    const pollInterval = attachment.pollIntervalPinned
      ? attachment.pollInterval
      : undefined;
    const initialPresence = opts.initialPresence ?? doc.getMyPresence();

    // Close the window to concurrent syncs before the queue is touched. Two
    // hazards, and they need two different guards:
    //
    // - A sync already in flight. Its response removes pushed changes from the
    //   queue by checkpoint, so discarding underneath it would apply that
    //   removal to a queue it never saw. Every sync path — the loop and the
    //   public `Client.sync` — runs inside the client's task queue, and that
    //   queue runs strictly one task at a time, so taking a turn in it waits
    //   for an in-flight sync whether or not that sync registered itself with
    //   `setSyncPromise`. `waitForSyncComplete` alone would not be enough: a
    //   hand-driven `Client.sync` is invisible to an attachment that was never
    //   handed its promise. (It is kept below for the one sync-adjacent path
    //   that runs outside the queue, a `keepalive` detach.)
    // - A *fresh* sync starting in one of the await gaps that follow. Holding
    //   the queue across the whole recovery is not an option — the `detach` and
    //   `attach` below enqueue tasks of their own, and the queue is serial, so
    //   nesting would deadlock. The span is covered instead by the detaching
    //   flag the sync loop already honours, set here rather than left to
    //   `detachDocument`, and cleared again on the rollback path below where
    //   the document stays attached.
    let discarded: Array<Change<P>> = [];
    await this.enqueueTask(async () => {
      attachment.markDetaching();
      await attachment.waitForSyncComplete();

      // Take the offline-persistence layer out of the picture before the queue
      // is emptied. Its log is keyed by `clientSeq` and its watermark only
      // moves forward, so a log left holding the discarded changes would
      // survive the re-anchor and be replayed into a document the server has
      // already refused them for. Unsubscribing first also stops an append
      // from firing against a queue that is about to be emptied.
      if (attachment.unsubscribePersist) {
        attachment.unsubscribePersist();
        attachment.unsubscribePersist = undefined;
      }
      this.persistStates.delete(this.storeKey(doc.getKey()));
      await this.removeFromStore(doc.getKey());

      discarded = doc.discardLocalChanges();
    });

    const structs = discarded.map((change) => change.toStruct());
    logger.info(
      `[RS] c:"${this.getKey()}" resync d:"${doc.getKey()}", ` +
        `discarded:${discarded.length}`,
    );

    try {
      // Detach without the presence clear a detach normally mints: the queue is
      // empty and `discardLocalChanges` leaves the counter past the acked
      // checkpoint, so any change minted here would present a `clientSeq` hole
      // and be rejected with `ErrInvalidClientSeq` — turning the recovery into
      // a second dead end. The presence stays stored on the server — a
      // client's own detach does not clear it — until the re-attach that
      // follows puts this client's presence again; `resetForReanchor` clears
      // it locally a moment later.
      await this.detachDocument(doc, { skipPresenceClear: true });
    } catch (err) {
      // The detach is the point of no return, and it did not happen: hand the
      // refused changes back so the document is left exactly as it was found —
      // still attached, queue intact, counter untouched, syncing — and the call
      // can be retried once the webhook relents. `detachDocument` resets the
      // detaching flag on its own failure path, but not when it throws before
      // enqueueing, so reset it here too; it is idempotent.
      doc.restoreLocalChanges(discarded);
      attachment.resetDetaching();
      logger.error(
        `[RS] c:"${this.getKey()}" resync d:"${doc.getKey()}" detach failed; ` +
          `local changes restored`,
        err,
      );
      throw err;
    }

    // Past here the changes are gone for good, so report them before the step
    // that can still fail. An app listening for the data-loss event gets them
    // even if the re-attach below throws.
    this.emitLocalChangesDropped(doc, 'write-denied', structs);

    doc.resetForReanchor();
    await this.attachDocument(doc, {
      syncMode,
      documentPollInterval: pollInterval,
      disableGC,
      initialPresence,
    });

    // The `ErrPermissionDenied` that led here stopped the sync loop:
    // `handleConnectError` does not retry it, so the loop's catch cleared
    // `SyncLoop` and scheduled no further tick. Re-attaching alone does not
    // revive it — unlike `attachChannel`, `attachDocument` never starts the
    // loop — so a recovered document would sit attached and never sync again.
    if (!this.conditions[ClientCondition.SyncLoop]) {
      this.runSyncLoop();
    }

    return structs;
  }

  /**
   * `attachChannel` attaches the given channel to this client. The channel is
   * registered locally and the server is notified on the next RefreshChannel
   * heartbeat.
   */
  public async attachChannel(
    channel: Channel,
    opts: AttachChannelOptions = {},
  ): Promise<Channel> {
    if (channel.getStatus() !== ChannelStatus.Detached) {
      throw new YorkieError(
        Code.ErrNotDetached,
        `${channel.getKey()} is not detached`,
      );
    }

    const syncMode = opts.syncMode ?? SyncMode.Realtime;
    this.assertValidChannelSyncMode(syncMode);

    if (
      opts.channelHeartbeatInterval !== undefined &&
      opts.channelHeartbeatInterval <= 0
    ) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        'channelHeartbeatInterval must be greater than 0',
      );
    }

    const pollIntervalPinned = opts.channelHeartbeatInterval !== undefined;
    const pollInterval =
      opts.channelHeartbeatInterval ?? this.channelHeartbeatInterval;

    // Capture before queueing: teardown must invalidate this attach even
    // if activation finishes before the task runs. An inactive client is
    // not a lost session here — channels attach without activation, so the
    // capture only rejects an attach whose client was torn down underneath
    // it (see `captureSession`).
    const ownsSession = this.captureSession(true);
    const task = async () => {
      // Registering the channel on a client torn down since this attach was
      // requested would leave an attachment nothing detaches and restart its
      // sync loop.
      if (!ownsSession()) {
        throw new YorkieError(
          Code.ErrClientNotActivated,
          `${this.key} lost its session while attaching ${channel.getKey()}`,
        );
      }

      // A new channel after completed teardown starts a fresh lazy lifecycle.
      // The old ID and stop flag would otherwise suppress the heartbeat loop
      // and prevent its first response from adopting the new server client ID.
      if (!this.isActive() && (this.id !== undefined || this.deactivating)) {
        this.id = undefined;
        this.actorID = undefined;
        this.deactivating = false;
        this.conditions[ClientCondition.SyncLoop] = false;
      }

      // Channel gets its actor ID from the first refresh response. If the
      // client was already activated (or another channel has triggered the
      // first refresh), propagate the existing id.
      if (this.id) {
        channel.setActor(this.id);
      }

      const attachment = new Attachment<Channel>(
        (err) => this.loopRetryDelay(err, this.reconnectStreamDelay),
        channel,
        '', // sessionID populated on first refresh response
        syncMode,
        pollInterval,
        pollIntervalPinned,
      );

      // Forward local broadcast events to the RPC client. Capture the
      // unsubscribe so `detachInternal` can tear it down — otherwise
      // re-attaching the same channel accumulates duplicate handlers.
      attachment.unsubscribeLocalBroadcast = channel.subscribe(
        'local-broadcast',
        (event) => {
          const { topic, payload, options } = event;
          this.broadcast(channel.getKey(), topic, payload, options).catch(
            (error) => {
              if (options?.error) options.error(error);
              logger.error(`[BC] c:"${this.getKey()}" failed: ${error}`);
            },
          );
        },
      );

      this.attachmentMap.set(channel.getKey(), attachment);
      this.liveAttachments.set(attachment, channel.getKey());

      // Make sure the sync loop is running so the first refresh fires.
      // The watch stream is opened later by syncInternal once the first
      // refresh response populates this.id (the watch RPC requires it).
      if (!this.conditions[ClientCondition.SyncLoop]) {
        this.runSyncLoop();
      }

      logger.info(
        `[AP] c:"${this.getKey()}" attaches p:"${channel.getKey()}" mode:${syncMode}`,
      );
      return channel;
    };

    return this.enqueueTask(task);
  }

  /**
   * `detachChannel` detaches the given channel from this client. The detach
   * is a local cleanup; the server reclaims the session via TTL when
   * heartbeats stop.
   */
  public async detachChannel(channel: Channel): Promise<Channel> {
    const attachment = this.attachmentMap.get(channel.getKey()) as
      | Attachment<Channel>
      | undefined;
    // The key alone is not enough: another Channel of the same key may hold
    // it now (attached again while an earlier detach was pending), and
    // detaching through a stale object must not take that one down.
    if (!attachment || attachment.resource !== channel) {
      throw new YorkieError(
        Code.ErrNotAttached,
        `${channel.getKey()} is not attached`,
      );
    }

    // Mark the attachment as detaching so the sync loop's
    // `attachment.isDetaching()` guard skips it, and wait for any
    // in-flight RefreshChannel to finish before tearing down. Without
    // this, a concurrent first-call refresh would land on a detached
    // channel and emit a PresenceChanged event after the user has
    // detached — and would even re-create the session on the server.
    attachment.markDetaching();
    await attachment.waitForSyncComplete();

    const task = async () => {
      // No DetachChannel RPC: the server reclaims the session via TTL.
      // We only need local cleanup.
      channel.applyStatus(ChannelStatus.Detached);
      // Tear down the attachment captured above, not whatever the key holds
      // now: a Channel of the same key attached while this detach waited is
      // a different attachment and stays.
      this.detachInternal(channel.getKey(), attachment);

      logger.info(
        `[DP] c:"${this.getKey()}" detaches p:"${channel.getKey()}" (local)`,
      );
      return channel;
    };

    return this.enqueueTask(task);
  }

  /**
   * `changeSyncMode` changes the synchronization mode of the given document.
   */
  public async changeSyncMode<R, P extends Indexable>(
    doc: Document<R, P>,
    syncMode: SyncMode,
  ): Promise<Document<R, P>>;

  /**
   * `changeSyncMode` changes the synchronization mode of the given channel.
   */
  public async changeSyncMode(
    channel: Channel,
    syncMode: SyncMode,
  ): Promise<Channel>;

  /**
   * `changeSyncMode` changes the synchronization mode of the given resource.
   */
  public async changeSyncMode(
    resource: Document<any, any> | Channel,
    syncMode: SyncMode,
  ): Promise<Document<any, any> | Channel> {
    // The switch runs on the task queue, so it waits for a sync that is
    // already pulling. A pause must still cover that pull: by the time its
    // response arrives the caller has asked not to receive anything (an IME
    // composition, for example), so mark the request now and let the
    // response guard in `syncInternal` see it. A document that is not
    // attached yet has no attachment to mark; its switch still applies once
    // the queue reaches it.
    const pausing =
      resource instanceof Document &&
      (syncMode === SyncMode.RealtimePushOnly ||
        syncMode === SyncMode.RealtimeSyncOff)
        ? this.attachmentMap.get(resource.getKey())
        : undefined;
    if (pausing) {
      pausing.pendingPullPauses += 1;
    }

    return this.enqueueTask(async () => {
      try {
        if (resource instanceof Channel) {
          return await this.changeChannelSyncMode(resource, syncMode);
        }
        return await this.changeDocumentSyncMode(resource, syncMode);
      } finally {
        if (pausing) {
          pausing.pendingPullPauses -= 1;
        }
      }
    });
  }

  private async changeDocumentSyncMode<R, P extends Indexable>(
    doc: Document<R, P>,
    syncMode: SyncMode,
  ): Promise<Document<R, P>> {
    if (!this.isActive()) {
      throw new YorkieError(
        Code.ErrClientNotActivated,
        `${this.key} is not active`,
      );
    }

    const attachment = this.attachmentMap.get(doc.getKey());
    if (!attachment) {
      throw new YorkieError(
        Code.ErrNotAttached,
        `${doc.getKey()} is not attached`,
      );
    }

    const prevSyncMode = attachment.syncMode;
    if (prevSyncMode === syncMode) {
      return doc;
    }

    // Tear down stream first if leaving a stream-using mode (prevents the
    // sync loop from observing an inconsistent mode while the stream is
    // still live).
    if (syncMode === SyncMode.Manual || syncMode === SyncMode.Polling) {
      attachment.cancelWatchStream();
    }

    attachment.changeSyncMode(syncMode);

    // NOTE(hackerwins): In non-pushpull mode, the client does not receive
    // change events from the server. Therefore, we need to set
    // `changeEventReceived` to true to sync the local and remote changes.
    // This has limitations in that unnecessary syncs occur if the client
    // and server do not have any changes.
    if (syncMode === SyncMode.Realtime) {
      attachment.changeEventReceived = true;
    }

    // Recompute interval default if the user did not pin it.
    if (!attachment.pollIntervalPinned) {
      attachment.pollInterval =
        syncMode === SyncMode.Polling ? DefaultDocumentPollIntervalMs : 0;
    }

    // RealtimePushOnly and RealtimeSyncOff retain the watch stream, so
    // no restart is needed when transitioning between them and Realtime.
    // Only Manual and Polling are stream-less modes.
    // Start watch stream if entering a stream-using mode from a stream-less one.
    if (
      (prevSyncMode === SyncMode.Manual || prevSyncMode === SyncMode.Polling) &&
      syncMode !== SyncMode.Manual &&
      syncMode !== SyncMode.Polling
    ) {
      attachment.resetCancelled();
      await this.runWatchLoop(doc.getKey());
    }

    return doc;
  }

  /**
   * `assertValidChannelSyncMode` rejects sync modes that are not valid for
   * channels. `RealtimePushOnly` and `RealtimeSyncOff` are document-only.
   */
  private assertValidChannelSyncMode(syncMode: SyncMode): void {
    if (
      syncMode !== SyncMode.Manual &&
      syncMode !== SyncMode.Realtime &&
      syncMode !== SyncMode.Polling
    ) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `invalid channel sync mode: ${syncMode}`,
      );
    }
  }

  private async changeChannelSyncMode(
    channel: Channel,
    syncMode: SyncMode,
  ): Promise<Channel> {
    const attachment = this.attachmentMap.get(channel.getKey());
    if (!attachment) {
      throw new YorkieError(
        Code.ErrNotAttached,
        `${channel.getKey()} is not attached`,
      );
    }

    const prevSyncMode = attachment.syncMode;
    if (prevSyncMode === syncMode) {
      return channel;
    }

    this.assertValidChannelSyncMode(syncMode);

    // Tear down stream if leaving Realtime.
    if (prevSyncMode === SyncMode.Realtime) {
      attachment.cancelWatchStream();
    }

    attachment.changeSyncMode(syncMode);

    // Recompute interval default if the user did not pin it.
    if (!attachment.pollIntervalPinned) {
      attachment.pollInterval =
        syncMode === SyncMode.Manual ? 0 : this.channelHeartbeatInterval;
    }

    // Start watch stream if entering Realtime.
    if (syncMode === SyncMode.Realtime) {
      attachment.resetCancelled();
      await this.runWatchLoop(channel.getKey());
    }

    return channel;
  }

  /**
   * `sync` pushes local changes of the attached documents to the server and
   * receives changes of the remote replica from the server then apply them to
   * local documents.
   *
   * For Channel in manual mode, it refreshes the TTL by sending a heartbeat.
   */
  public sync<R, P extends Indexable>(
    doc?: Document<R, P>,
  ): Promise<Array<Document<R, P>>>;

  /**
   * `sync` refreshes the TTL of the given channel by sending a heartbeat.
   * This is used for manual mode channel.
   */
  public sync(channel: Channel): Promise<Channel>;

  /**
   * `sync` implementation that handles both Document and Channel.
   */
  public sync<R, P extends Indexable>(
    resource?: Document<R, P> | Channel,
  ): Promise<Array<Document<R, P>> | Channel> {
    if (!(resource instanceof Channel) && !this.isActive()) {
      throw new YorkieError(
        Code.ErrClientNotActivated,
        `${this.key} is not active`,
      );
    }

    if (resource instanceof Channel) {
      const attachment = this.attachmentMap.get(
        resource.getKey(),
      ) as Attachment<Channel>;
      if (!attachment) {
        throw new YorkieError(
          Code.ErrNotAttached,
          `${resource.getKey()} is not attached`,
        );
      }
      return this.enqueueTask(async () => {
        // Channels sync on an inactive client too, so this capture tracks
        // teardown only — matching the exemption above.
        const ownsSession = this.captureSession(true);
        return this.syncInternal(attachment).catch(async (err) => {
          logger.error(`[SY] c:"${this.getKey()}" err :`, err);
          await this.handleConnectError(err, false, ownsSession);
          throw err;
        });
      }) as Promise<Channel>;
    }

    if (resource instanceof Document) {
      // prettier-ignore
      const attachment = this.attachmentMap.get(resource.getKey()) as Attachment<Document<R, P>>;
      if (!attachment) {
        throw new YorkieError(
          Code.ErrNotAttached,
          `${resource.getKey()} is not attached`,
        );
      }
      return this.enqueueTask(async () => {
        const ownsSession = this.captureSession();
        return this.trackSync(
          attachment,
          this.syncInternal(attachment, SyncMode.Realtime),
        ).catch(async (err) => {
          logger.error(`[SY] c:"${this.getKey()}" err :`, err);
          if (isErrorCode(err, Code.ErrEpochMismatch)) {
            attachment.resource.publish([
              {
                type: DocEventType.EpochMismatch,
                value: {
                  method: 'PushPull',
                },
              },
            ]);
          }
          await this.handleConnectError(err, false, ownsSession);
          throw err;
        });
      }) as Promise<Array<Document<R, P>>>;
    }

    return this.enqueueTask(async () => {
      const ownsSession = this.captureSession();
      const promises = [];
      for (const [, attachment] of this.attachmentMap) {
        // Only sync Document resources that have syncMode defined
        if (
          attachment.syncMode !== undefined &&
          attachment.resource instanceof Document
        ) {
          promises.push(
            this.trackSync(
              attachment,
              this.syncInternal(
                attachment as Attachment<Document<R, P>>,
                attachment.syncMode,
              ),
            ),
          );
        }
      }
      return Promise.all(promises).catch(async (err) => {
        logger.error(`[SY] c:"${this.getKey()}" err :`, err);
        await this.handleConnectError(err, false, ownsSession);
        throw err;
      });
    }) as Promise<Array<Document<R, P>>>;
  }

  /**
   * `remove` removes the given document.
   */
  public remove<R, P extends Indexable>(doc: Document<R, P>): Promise<void> {
    if (!this.isActive()) {
      throw new YorkieError(
        Code.ErrClientNotActivated,
        `${this.key} is not active`,
      );
    }
    const attachment = this.attachmentMap.get(doc.getKey());
    if (!attachment) {
      throw new YorkieError(
        Code.ErrNotAttached,
        `${doc.getKey()} is not attached`,
      );
    }
    doc.setActor((this.actorID ?? this.id)!);

    const buildPack = (): PbChangePack => {
      const pack = converter.toChangePack(doc.createChangePack());
      pack.isRemoved = true;
      return pack;
    };
    // Built here rather than inside the task, as before: the pack a remove
    // sends is the document as the caller saw it. A presence-base retry
    // rebuilds it, which is the one case it has to be rebuilt -- the patch it
    // carried has just been rewritten into a full put.
    let pending: PbChangePack | undefined = buildPack();

    const ownsSession = this.captureSession();
    const ownsAttachment = () =>
      ownsSession() && this.attachmentMap.get(doc.getKey()) === attachment;
    return this.enqueueTask(async () => {
      if (!ownsAttachment()) {
        return;
      }
      try {
        const res = await this.pushWithPresenceBase(
          doc,
          () => {
            const pack = pending ?? buildPack();
            pending = undefined;
            return pack;
          },
          (changePack) =>
            this.rpcClient.removeDocument(
              {
                clientId: this.id!,
                documentId: attachment.resourceID,
                changePack,
              },
              { headers: { 'x-shard-key': `${this.apiKey}/${doc.getKey()}` } },
            ),
        );

        if (!ownsAttachment()) {
          return;
        }
        const pack = converter.fromChangePack<P>(res.changePack!);
        doc.applyChangePack(pack);
        this.detachInternal(doc.getKey());
        // The document is gone server-side; keeping a local envelope for it
        // would leave the Tier-3 purge guard to discover that on some later
        // attach.
        await this.removeFromStore(doc.getKey());

        logger.info(`[RD] c:"${this.getKey()}" removes d:"${doc.getKey()}"`);
      } catch (err) {
        logger.error(`[RD] c:"${this.getKey()}" err :`, err);
        await this.handleConnectError(err, false, ownsSession);
        throw err;
      }
    });
  }

  /**
   * `getID` returns the per-session id of this client. It is the wire
   * `clientId` used for RPC routing, not the actor stamped into document
   * changes. Use {@link getActorID} for the change author.
   */
  public getID(): string | undefined {
    return this.id;
  }

  /**
   * `getActorID` returns the actor stamped into this client's document
   * changes. On a server that supports stable actors it is the stable actor
   * derived from the project and client key (`ActivateClientResponse.actorId`);
   * otherwise it falls back to the per-session id. This is the actor a version
   * vector is keyed by, so tests and callers that reason about change
   * authorship or GC must use this, not {@link getID}.
   */
  public getActorID(): ActorID | undefined {
    return this.actorID;
  }

  /**
   * `getKey` returns a key of client.
   */
  public getKey(): string {
    return this.key;
  }

  /**
   * `storeKey` scopes a document key to this client's identity before it is
   * used as a `DocStore` key. The session lock is already scoped by
   * `apiKey/clientKey/docKey`; the store must match so a store shared across
   * identities (different apiKey/clientKey) cannot collide on the bare docKey
   * and hand one identity another's persisted envelope. Built through
   * {@link namespaceOf}, so the scoping is injective.
   */
  private storeKey(docKey: string): string {
    return namespaceOf(this.apiKey, this.key, docKey);
  }

  /**
   * `persistToStore` saves the given bytes for a store key, serializing writes
   * per key so concurrent saves for the same document cannot interleave and
   * persist stale bytes (an earlier save resolving after a later one). Each key
   * chains onto its previous save; failures are logged, not thrown, and do not
   * break the chain for the next write. `onError` labels the log site.
   */
  private persistToStore(
    storeKey: string,
    bytes: Uint8Array,
    onError: (err: unknown) => void,
  ): void {
    const store = this.store;
    if (!store || this.persistDisabled.has(storeKey)) {
      return;
    }
    const prev = this.persistQueues.get(storeKey);
    // With no in-flight write for this key, start the write synchronously so
    // a store whose `save` has synchronous side effects (e.g. MemoryDocStore)
    // lands immediately, preserving the pre-serialization observable timing.
    // Only when a previous write is still pending do we chain after it, which
    // is exactly the interleaving case this guards against.
    const next = (
      prev
        ? prev
            .catch(() => undefined)
            .then(() => store.saveSnapshot(storeKey, bytes))
        : store.saveSnapshot(storeKey, bytes)
    ).catch(onError);
    this.persistQueues.set(storeKey, next);
    // Drop the queue entry once this write is the tail, so the map does not grow
    // for keys that stop being written.
    void next.finally(() => {
      if (this.persistQueues.get(storeKey) === next) {
        this.persistQueues.delete(storeKey);
      }
    });
  }

  /**
   * `snapshotWithinBudget` serializes a document for persistence and measures
   * what that cost. It answers `undefined` when the cost exceeds the client's
   * budget, having already latched persistence off for that document and
   * published {@link DocEventType.PersistDisabled}.
   *
   * Every snapshot write goes through here, which is the point: the budget is
   * only meaningful if nothing can serialize behind its back, and latching has
   * to tear down the subscription rather than merely skip a write — otherwise
   * each later edit keeps paying the serialization the budget exists to avoid.
   * The waste is bounded to the one measurement that discovers the problem.
   */
  private snapshotWithinBudget<R, P extends Indexable>(
    doc: Document<R, P>,
    storeKey: string,
  ): Uint8Array | undefined {
    if (this.persistDisabled.has(storeKey)) {
      return undefined;
    }
    const startedAt = Date.now();
    const bytes = doc.toBytes();
    const millis = Date.now() - startedAt;

    const tooLarge =
      this.maxPersistBytes !== undefined && bytes.length > this.maxPersistBytes;
    const tooSlow =
      this.maxPersistMillis !== undefined && millis > this.maxPersistMillis;
    if (!tooLarge && !tooSlow) {
      return bytes;
    }

    logger.warn(
      `[PS] c:"${this.getKey()}" d:"${doc.getKey()}" persistence disabled ` +
        `(${bytes.length} bytes, ${millis}ms)`,
    );
    this.persistDisabled.add(storeKey);
    this.persistStates.delete(storeKey);
    const attachment = this.attachmentMap.get(doc.getKey());
    if (attachment?.unsubscribePersist) {
      attachment.unsubscribePersist();
      attachment.unsubscribePersist = undefined;
    }
    doc.publish([
      {
        type: DocEventType.PersistDisabled,
        value: {
          reason: tooLarge ? 'too-large' : 'too-slow',
          bytes: bytes.length,
          millis,
        },
      },
    ]);
    return undefined;
  }

  /**
   * `persistSnapshotOrPoison` writes a snapshot and re-poisons the log if that
   * write fails.
   *
   * Every snapshot write is also a *repair*: the callers reset the log
   * accounting and clear `poisoned` before it resolves, so that appends can
   * resume immediately. If the write then rejects, the store still holds the
   * old snapshot and whatever holed log went with it, while the client
   * believes the log is clean — the next append lands past the hole and the
   * following restore discards everything since the base snapshot. A
   * randomized fuzz over the transition space wedged 8 of 60 seeds this way.
   *
   * Re-poisoning makes the next edit try the snapshot again, which is the
   * behaviour the design's failure table already describes.
   */
  private persistSnapshotOrPoison(
    storeKey: string,
    bytes: Uint8Array,
    onError: (err: unknown) => void,
  ): void {
    this.persistToStore(storeKey, bytes, (err) => {
      // Re-read: a latch or a detach may have replaced or removed this entry
      // between the write and its rejection.
      const current = this.persistStates.get(storeKey);
      if (current) {
        current.poisoned = true;
      }
      onError(err);
    });
  }

  /**
   * `appendToStore` appends one change for a store key, chained onto the same
   * per-key write queue `persistToStore` uses so an append can never overtake
   * the snapshot it belongs after. Failures are logged, not thrown: the store
   * may trail the document, and must never break the editing path.
   */
  private appendToStore(
    storeKey: string,
    change: StoredChange,
    onError: (err: unknown) => void,
  ): void {
    const store = this.store;
    if (!store || this.persistDisabled.has(storeKey)) {
      return;
    }
    const prev = this.persistQueues.get(storeKey);
    const next = (
      prev
        ? prev
            .catch(() => undefined)
            .then(() => store.appendChange(storeKey, change))
        : store.appendChange(storeKey, change)
    ).catch(onError);
    this.persistQueues.set(storeKey, next);
    void next.finally(() => {
      if (this.persistQueues.get(storeKey) === next) {
        this.persistQueues.delete(storeKey);
      }
    });
  }

  /**
   * `saveMetaToStore` records the post-sync header, leaving the snapshot and
   * the change log intact. It does **not** drop acknowledged entries: the log
   * is the delta between the snapshot and current content as well as the queue
   * of un-pushed changes, and a push-ack brings the snapshot no further
   * forward, so trimming would leave that content in neither place. Only
   * compaction trims, by folding the entries into a new snapshot first.
   *
   * Deliberately not a snapshot: an online client syncs
   * constantly, and re-serializing per sync would reintroduce the cost the
   * incremental path removes.
   */
  private saveMetaToStore(
    storeKey: string,
    bytes: Uint8Array,
    onError: (err: unknown) => void,
  ): void {
    const store = this.store;
    if (!store || this.persistDisabled.has(storeKey)) {
      return;
    }
    // The accounting is untouched: `saveMeta` no longer trims the log, so the
    // entries it describes are all still there and still count toward the
    // compaction threshold.
    const prev = this.persistQueues.get(storeKey);
    const next = (
      prev
        ? prev
            .catch(() => undefined)
            .then(() => store.saveMeta(storeKey, bytes))
        : store.saveMeta(storeKey, bytes)
    ).catch(onError);
    this.persistQueues.set(storeKey, next);
    void next.finally(() => {
      if (this.persistQueues.get(storeKey) === next) {
        this.persistQueues.delete(storeKey);
      }
    });
  }

  /**
   * `removeFromStore` clears the persisted envelope for a document key, scoped
   * to this client's identity. A flaky store must not abort the attach/recover
   * path, so a rejection is logged rather than thrown.
   */
  private async removeFromStore(docKey: string): Promise<void> {
    if (!this.store) {
      return;
    }
    const store = this.store;
    const storeKey = this.storeKey(docKey);
    // Chained on the same per-key queue as the writes. Bypassing it lets an
    // in-flight write resurrect the entry the remove exists to destroy — and
    // every caller here removes precisely because the envelope must never be
    // restored again.
    const prev = this.persistQueues.get(storeKey);
    const next = (
      prev
        ? prev.catch(() => undefined).then(() => store.remove(storeKey))
        : store.remove(storeKey)
    ).catch((err) => {
      logger.warn(
        `[PS] c:"${this.getKey()}" d:"${docKey}" store remove failed:`,
        err,
      );
    });
    this.persistQueues.set(storeKey, next);
    void next.finally(() => {
      if (this.persistQueues.get(storeKey) === next) {
        this.persistQueues.delete(storeKey);
      }
    });
    await next;
  }

  /**
   * `removeFlushedEnvelope` drops the persisted envelope of a document a
   * keepalive deactivate flushed, once its detach has been answered.
   *
   * By then this client has torn its session down and released the document's
   * session lock, so the envelope is no longer unambiguously ours: a page that
   * resumes from the back/forward cache processes the answer long after
   * another tab — or another `Client` of the same identity, which shares the
   * `apiKey/clientKey/docKey` store scope — may have taken the document over
   * and written an envelope of its own. So take the single-active-session lock
   * as a probe first and skip the removal when it is held elsewhere.
   *
   * The probe is released before the removal rather than held across it:
   * holding it would fail a concurrent attach with
   * `ErrDocumentOpenElsewhere`, turning a stale envelope into a user-visible
   * error on exactly the re-attach this is meant to protect. A session that
   * takes the lock in that gap holds nothing the removal can lose — every byte
   * of the envelope is behind the pack the detach landed, and its own edits
   * are persisted after it.
   */
  private async removeFlushedEnvelope(docKey: string): Promise<void> {
    if (!this.store) {
      return;
    }
    const lockName =
      'yorkie-session:' + namespaceOf(this.apiKey, this.key, docKey);
    let handle: SessionLockHandle | undefined;
    try {
      handle = await this.sessionLock.acquire(lockName);
    } catch (err) {
      logger.warn(
        `[PS] c:"${this.getKey()}" d:"${docKey}" session probe failed:`,
        err,
      );
      return;
    }
    if (!handle) {
      // Another session owns the document now; its envelope is not ours.
      return;
    }
    handle.release();
    await this.removeFromStore(docKey);
  }

  /**
   * `emitLocalChangesDropped` surfaces an app-visible data-loss event carrying
   * the un-pushed local changes the offline-persistence layer had to discard.
   * The design mandates raising this instead of silently dropping edits when a
   * persisted envelope cannot be reconciled with the server (a stale-epoch
   * re-anchor, a server-side purge, or a store reused under a different actor).
   */
  private emitLocalChangesDropped<R, P extends Indexable>(
    doc: Document<R, P>,
    reason: LocalChangesDroppedReason,
    changes: Array<ChangeStruct<P>>,
  ): void {
    doc.publish([
      {
        type: DocEventType.LocalChangesDropped,
        value: { reason, changes },
      },
    ]);
  }

  /**
   * `isActive` checks if the client is active.
   */
  public isActive(): boolean {
    return this.status === ClientStatus.Activated;
  }

  /**
   * `getStatus` returns the status of this client.
   */
  public getStatus(): ClientStatus {
    return this.status;
  }

  /**
   * `getCondition` returns the condition of this client.
   */
  public getCondition(condition: ClientCondition): boolean {
    return this.conditions[condition];
  }

  /**
   * `createRevision` creates a new revision for the given document.
   */
  public async createRevision<R, P extends Indexable>(
    doc: Document<R, P>,
    label: string,
    description?: string,
  ): Promise<RevisionSummary> {
    if (!this.isActive()) {
      throw new YorkieError(
        Code.ErrClientNotActivated,
        `${this.key} is not active`,
      );
    }
    const attachment = this.attachmentMap.get(doc.getKey());
    if (!attachment) {
      throw new YorkieError(
        Code.ErrNotAttached,
        `${doc.getKey()} is not attached`,
      );
    }

    const task = async () => {
      const ownsSession = this.captureSession();
      try {
        const res = await this.rpcClient.createRevision(
          {
            clientId: this.id!,
            documentId: attachment.resourceID,
            label,
            description: description || '',
          },
          { headers: { 'x-shard-key': `${this.apiKey}/${doc.getKey()}` } },
        );

        if (!res.revision) {
          throw new YorkieError(
            Code.ErrInvalidArgument,
            'revision is not returned',
          );
        }

        logger.info(
          `[CR] c:"${this.getKey()}" creates revision d:"${doc.getKey()}" l:"${label}"`,
        );

        return converter.toRevisionSummary(res.revision);
      } catch (err) {
        logger.error(`[CR] c:"${this.getKey()}" err :`, err);
        await this.handleConnectError(err, false, ownsSession);
        throw err;
      }
    };

    return this.enqueueTask(task);
  }

  /**
   * `listRevisions` lists all revisions for the given document.
   */
  public async listRevisions<R, P extends Indexable>(
    doc: Document<R, P>,
    options?: {
      pageSize?: number;
      offset?: number;
      isForward?: boolean;
    },
  ): Promise<Array<RevisionSummary>> {
    if (!this.isActive()) {
      throw new YorkieError(
        Code.ErrClientNotActivated,
        `${this.key} is not active`,
      );
    }
    const attachment = this.attachmentMap.get(doc.getKey());
    if (!attachment) {
      throw new YorkieError(
        Code.ErrNotAttached,
        `${doc.getKey()} is not attached`,
      );
    }

    const task = async () => {
      const ownsSession = this.captureSession();
      try {
        const res = await this.rpcClient.listRevisions(
          {
            clientId: this.id!,
            documentId: attachment.resourceID,
            pageSize: options?.pageSize || 10,
            offset: options?.offset || 0,
            isForward: options?.isForward ?? false,
          },
          { headers: { 'x-shard-key': `${this.apiKey}/${doc.getKey()}` } },
        );

        logger.info(
          `[LR] c:"${this.getKey()}" lists revisions d:"${doc.getKey()}" count:${
            res.revisions.length
          }`,
        );

        return res.revisions.map(converter.toRevisionSummary);
      } catch (err) {
        logger.error(`[LR] c:"${this.getKey()}" err :`, err);
        await this.handleConnectError(err, false, ownsSession);
        throw err;
      }
    };

    return this.enqueueTask(task);
  }

  /**
   * `getRevision` retrieves a specific revision by its ID with full snapshot data.
   */
  public async getRevision<R, P extends Indexable>(
    doc: Document<R, P>,
    revisionID: string,
  ): Promise<RevisionSummary> {
    if (!this.isActive()) {
      throw new YorkieError(
        Code.ErrClientNotActivated,
        `${this.key} is not active`,
      );
    }
    const attachment = this.attachmentMap.get(doc.getKey());
    if (!attachment) {
      throw new YorkieError(
        Code.ErrNotAttached,
        `${doc.getKey()} is not attached`,
      );
    }

    const task = async () => {
      const ownsSession = this.captureSession();
      try {
        const res = await this.rpcClient.getRevision(
          {
            clientId: this.id!,
            documentId: attachment.resourceID,
            revisionId: revisionID,
          },
          { headers: { 'x-shard-key': `${this.apiKey}/${doc.getKey()}` } },
        );

        if (!res.revision) {
          throw new YorkieError(
            Code.ErrInvalidArgument,
            'revision is not returned',
          );
        }

        logger.info(
          `[GR] c:"${this.getKey()}" gets revision d:"${doc.getKey()}" r:"${revisionID}"`,
        );

        return converter.toRevisionSummary(res.revision);
      } catch (err) {
        logger.error(`[GR] c:"${this.getKey()}" err :`, err);
        await this.handleConnectError(err, false, ownsSession);
        throw err;
      }
    };

    return this.enqueueTask(task);
  }

  /**
   * `restoreRevision` restores the document to the given revision.
   */
  public async restoreRevision<R, P extends Indexable>(
    doc: Document<R, P>,
    revisionId: string,
  ): Promise<void> {
    if (!this.isActive()) {
      throw new YorkieError(
        Code.ErrClientNotActivated,
        `${this.key} is not active`,
      );
    }
    const attachment = this.attachmentMap.get(doc.getKey());
    if (!attachment) {
      throw new YorkieError(
        Code.ErrNotAttached,
        `${doc.getKey()} is not attached`,
      );
    }

    const task = async () => {
      const ownsSession = this.captureSession();
      try {
        await this.rpcClient.restoreRevision(
          {
            clientId: this.id!,
            documentId: attachment.resourceID,
            revisionId,
          },
          { headers: { 'x-shard-key': `${this.apiKey}/${doc.getKey()}` } },
        );

        logger.info(
          `[RR] c:"${this.getKey()}" restores revision d:"${doc.getKey()}" r:"${revisionId}"`,
        );
      } catch (err) {
        logger.error(`[RR] c:"${this.getKey()}" err :`, err);
        await this.handleConnectError(err, false, ownsSession);
        throw err;
      }
    };

    return this.enqueueTask(task);
  }

  /**
   * `peekChannel` reads the current session count of a channel without
   * creating a session on the server. Use this when the caller only needs
   * to display the count (e.g. "N people writing") without contributing to
   * it and without receiving broadcasts.
   *
   * Unlike `attach({ readOnly: true })`, this does not occupy a `Session`
   * entry on the server, does not generate heartbeat RPCs, and does not
   * subscribe to channel events. Polling is the caller's responsibility.
   */
  public async peekChannel(channelKey: string): Promise<number> {
    return this.enqueueTask(async () => {
      const firstKeyPath = channelKey.split('.')[0];
      const res = await this.rpcClient.peekChannel(
        { channelKey },
        {
          headers: {
            'x-shard-key': `${this.apiKey}/${firstKeyPath}`,
          },
        },
      );
      return Number(res.sessionCount);
    });
  }

  /**
   * `broadcast` broadcasts the given payload to the given topic.
   */
  public async broadcast(
    key: Key,
    topic: string,
    payload: any,
    options?: BroadcastOptions,
  ): Promise<void> {
    const attachment = this.attachmentMap.get(key);
    if (!attachment) {
      throw new YorkieError(Code.ErrNotAttached, `${key} is not attached`);
    }

    if (!validateSerializable(payload)) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        'payload is not serializable',
      );
    }

    const ch = attachment.resource as Channel;

    const maxRetries =
      options?.maxRetries ?? DefaultBroadcastOptions.maxRetries;
    const maxBackoff = DefaultBroadcastOptions.maxBackoff;

    let retryCount = 0;

    const exponentialBackoff = (retryCount: number) => {
      const retryInterval = Math.min(
        DefaultBroadcastOptions.initialRetryInterval * 2 ** retryCount,
        maxBackoff,
      );
      return retryInterval;
    };

    const doLoop = async (): Promise<void> => {
      return this.enqueueTask(async () => {
        const ownsSession = this.captureSession();
        try {
          await this.rpcClient.broadcast(
            {
              clientId: this.id!,
              channelKey: key,
              topic,
              payload: new TextEncoder().encode(JSON.stringify(payload)),
            },
            {
              headers: {
                'x-shard-key': `${this.apiKey}/${ch.getFirstKeyPath()}`,
              },
            },
          );

          logger.info(
            `[BC] c:"${this.getKey()}" broadcasts p:"${key}" t:"${topic}"`,
          );
        } catch (err) {
          logger.error(`[BC] c:"${this.getKey()}" err:`, err);

          // Only the retries are a loop: the first try is the app's call.
          if (await this.handleConnectError(err, retryCount > 0, ownsSession)) {
            // Publish auth-error event before handling the error
            if (isErrorCode(err, Code.ErrUnauthenticated)) {
              if (attachment.resource instanceof Channel) {
                attachment.resource.publish({
                  type: ChannelEventType.AuthError,
                  reason: errorMetadataOf(err).reason || 'unauthenticated',
                  method: 'Broadcast',
                });
              }
            }

            if (retryCount < maxRetries) {
              retryCount++;
              setTimeout(
                () => doLoop(),
                this.loopRetryDelay(err, exponentialBackoff(retryCount - 1)),
              );
              logger.info(
                `[BC] c:"${this.getKey()}" retry attempt ${retryCount}/${maxRetries}`,
              );
            } else {
              logger.error(
                `[BC] c:"${this.getKey()}" exceeded maximum retry attempts`,
              );
              throw err; // Stop retrying after maxRetries
            }
          }
        }
      });
    };

    return doLoop();
  }

  /**
   * `runSyncLoop` runs the sync loop. The sync loop pushes local changes to
   * the server and pulls remote changes from the server.
   */
  private runSyncLoop(): void {
    // A loop started earlier may still have a retry pending, up to 5s away
    // after a 401 (`loopRetryDelay`), when `activate` starts this one; it
    // must not run alongside.
    const generation = ++this.syncLoopGeneration;
    const doLoop = async (): Promise<void> => {
      if (generation !== this.syncLoopGeneration) {
        return;
      }
      if (this.deactivating) {
        logger.debug(`[SL] c:"${this.getKey()}" exit sync loop (deactivating)`);
        this.conditions[ClientCondition.SyncLoop] = false;
        return;
      }
      // Stop the loop only when nothing remains to sync. A channel-only client
      // has no `Activated` status until the first refresh succeeds, but its
      // attachment is enough to keep ticking.
      if (!this.isActive() && this.attachmentMap.size === 0) {
        logger.debug(`[SL] c:"${this.getKey()}" exit sync loop (idle)`);
        this.conditions[ClientCondition.SyncLoop] = false;
        return;
      }

      // Set when the task gets its turn, so the catch below judges the error
      // against the session whose `clientId` the syncs actually carried. A
      // `keepalive` deactivate can have torn this one down — and the app can
      // have activated a new one — while the syncs were in flight.
      let ownsSession = () => true;
      try {
        await this.enqueueTask(async () => {
          ownsSession = this.captureSession();
          const syncs: Array<any> = [];
          for (const [, attachment] of this.attachmentMap) {
            // Stop syncing if client is being deactivated.
            if (this.deactivating) {
              break;
            }

            if (!attachment.needSync(this.channelHeartbeatInterval)) {
              continue;
            }

            // Skip documents that are being detached.
            if (attachment.isDetaching()) {
              continue;
            }

            // Skip a document whose last push the server rejected outright:
            // resending the same pack cannot change its verdict. Only this
            // attachment is parked; the loop keeps syncing the rest and keeps
            // the channel heartbeats going. An explicit `client.sync(doc)`
            // after the document is shrunk clears it.
            if (attachment.isWriteRejected()) {
              continue;
            }

            // Reset changeEventReceived for Document resources
            const changeEventReceived = attachment.changeEventReceived;
            if (attachment.changeEventReceived !== undefined) {
              attachment.changeEventReceived = false;
            }

            const syncPromise = this.syncInternal(
              attachment,
              attachment.syncMode!,
            )
              .then(() => {})
              .catch((e) => {
                // The pull this sync owed a remote change never happened, so
                // put the flag back: with no local changes, `needSync` would
                // otherwise skip the document on the retry, and the change
                // would wait for the next remote event or Watch reconnect.
                if (changeEventReceived) {
                  attachment.changeEventReceived = true;
                }

                // `ErrPermissionDenied` rides the same event as
                // `ErrUnauthenticated`: both mean the server refused this
                // client's writes, and the app needs to tell that apart from a
                // network failure — `sync-failed` alone cannot. A denial
                // arriving before the app's own revocation signal (a lock, a
                // role downgrade, a revoked link) is often the *first* notice
                // it gets, and it is the trigger for `Client.resync`.
                if (
                  isErrorCode(e, Code.ErrUnauthenticated) ||
                  isErrorCode(e, Code.ErrPermissionDenied)
                ) {
                  attachment.resource.publish([
                    {
                      type: DocEventType.AuthError,
                      value: {
                        reason: errorMetadataOf(e).reason,
                        method: 'PushPull',
                      },
                    },
                  ]);
                }

                if (isErrorCode(e, Code.ErrEpochMismatch)) {
                  attachment.resource.publish([
                    {
                      type: DocEventType.EpochMismatch,
                      value: {
                        method: 'PushPull',
                      },
                    },
                  ]);
                }

                // A rejected write is this document's problem, not the
                // client's: park the attachment and swallow the error here,
                // so it never reaches `Promise.all` below. Letting it through
                // would take `handleConnectError` down the non-retry path and
                // stop the loop for every other attached document and for the
                // channel heartbeats that keep their sessions alive.
                // `syncInternal` has already published `write-rejected` on the
                // document, so the app still learns why this one stopped.
                if (
                  unretryableWriteCodes.some((code) => isErrorCode(e, code))
                ) {
                  attachment.markWriteRejected();
                  return;
                }

                throw e;
              })
              .finally(() => {
                attachment.clearSyncPromise();
              });

            attachment.setSyncPromise(syncPromise);
            syncs.push(syncPromise);
          }

          await Promise.all(syncs);
          setTimeout(doLoop, this.syncLoopDuration);
        });
      } catch (err) {
        // If the client is deactivating, suppress sync errors from
        // in-flight RPCs and stop the sync loop quietly.
        if (this.deactivating) {
          this.conditions[ClientCondition.SyncLoop] = false;
          return;
        }

        logger.error(`[SL] c:"${this.getKey()}" sync failed:`, err);
        if (await this.handleConnectError(err, true, ownsSession)) {
          setTimeout(doLoop, this.loopRetryDelay(err, this.retrySyncLoopDelay));
        } else {
          this.conditions[ClientCondition.SyncLoop] = false;
        }
      }
    };

    logger.debug(`[SL] c:"${this.getKey()}" run sync loop`);
    this.conditions[ClientCondition.SyncLoop] = true;
    doLoop();
  }

  /**
   * `runWatchLoop` runs the watch loop for the given resource (Document or Channel).
   * The watch loop listens to the events of the given resource from the server.
   */
  private async runWatchLoop(key: Key): Promise<void> {
    const attachment = this.attachmentMap.get(key);
    if (!attachment) {
      throw new YorkieError(Code.ErrNotAttached, `${key} is not attached`);
    }

    this.conditions[ClientCondition.WatchLoop] = true;
    return attachment.runWatchLoop(
      (
        onDisconnect: (err?: unknown) => void,
        ac: AbortController,
      ): Promise<[WatchStream, AbortController]> => {
        if (!this.isActive()) {
          this.conditions[ClientCondition.WatchLoop] = false;
          return Promise.reject(
            new YorkieError(
              Code.ErrClientNotActivated,
              `${this.key} is not active`,
            ),
          );
        }

        // NOTE(hackerwins): Check if the resource is still attached to prevent
        // watch stream creation after detachment.
        if (!this.attachmentMap.has(key)) {
          this.conditions[ClientCondition.WatchLoop] = false;
          return Promise.reject(
            new YorkieError(Code.ErrNotAttached, `${key} is not attached`),
          );
        }

        // Create watch stream based on resource type
        if (attachment.resource instanceof Document) {
          return this.createDocumentWatchStream(
            attachment as Attachment<Document<any, any>>,
            key,
            ac,
            onDisconnect,
          );
        } else if (attachment.resource instanceof Channel) {
          return this.createChannelWatchStream(
            attachment as Attachment<Channel>,
            key,
            ac,
            onDisconnect,
          );
        }

        return Promise.reject(
          new YorkieError(
            Code.ErrClientNotActivated,
            `Unknown resource type for ${key}`,
          ),
        );
      },
    );
  }

  /**
   * `createDocumentWatchStream` creates a watch stream for a Document.
   * @internal
   */
  private createDocumentWatchStream<R, P extends Indexable>(
    attachment: Attachment<Document<R, P>>,
    key: Key,
    ac: AbortController,
    onDisconnect: (err?: unknown) => void,
  ): Promise<[WatchStream, AbortController]> {
    // The session this stream belongs to, captured with the `clientId`
    // it is opened under: a late error must not deactivate a session that
    // a `keepalive` deactivate and a re-activation have since replaced.
    const ownsSession = this.captureSession();
    const stream = this.rpcClient.watch(
      {
        clientId: this.id!,
        // Declare the stable actor so the server keys watch peers and
        // watched/unwatched events by the same actor stamped into presence
        // changes. Send it or nothing (never the session id, which the server
        // rejects as a mismatch); an empty value makes the server fall back to
        // the session id, as old SDKs get by omitting the field.
        actorId: this.actorID ?? '',
        heartbeatIntervalMs: this.watchHeartbeatIntervalMs,
        resources: [
          {
            resource: {
              case: 'document',
              value: { documentId: attachment.resourceID },
            },
          },
        ],
      },
      {
        headers: { 'x-shard-key': `${this.apiKey}/${key}` },
        signal: ac.signal,
      },
    );

    attachment.resource.publish([
      {
        type: DocEventType.ConnectionChanged,
        value: StreamConnectionStatus.Connected,
      },
    ]);
    logger.info(`[WD] c:"${this.getKey()}" watches d:"${key}"`);

    // NOTE(hackerwins): Set changeEventReceived to true to prevent
    // event stream gap issues. This ensures sync loop continues even when
    // no remote change events are received immediately after watch stream starts.
    if (attachment.changeEventReceived !== undefined) {
      attachment.changeEventReceived = true;
    }

    const resetAndPublishDisconnect = () => {
      attachment.resource.resetOnlineClients();
      attachment.resource.publish([
        {
          type: DocEventType.Initialized,
          source: OpSource.Local,
          value: attachment.resource.getPresences(),
        },
      ]);
      attachment.resource.publish([
        {
          type: DocEventType.ConnectionChanged,
          value: StreamConnectionStatus.Disconnected,
        },
      ]);
    };

    return runWatchStream(
      {
        stream,
        ac,
        isInit: (resp) => resp.body.case === 'initialization',
        heartbeatIntervalOf: watchHeartbeatInterval,
        onResponse: (resp) =>
          this.handleWatchDocumentResponse(attachment, resp),
        onStreamEnd: () => {
          resetAndPublishDisconnect();
          logger.debug(`[WD] c:"${this.getKey()}" unwatches (stream ended)`);
        },
        onError: (err) => {
          resetAndPublishDisconnect();
          logger.debug(`[WD] c:"${this.getKey()}" unwatches`, err);
          if (isErrorCode(err, Code.ErrUnauthenticated)) {
            attachment.resource.publish([
              {
                type: DocEventType.AuthError,
                value: {
                  reason: errorMetadataOf(err).reason,
                  method: 'Watch',
                },
              },
            ]);
          }
        },
        onDisconnect,
      },
      (err) => this.handleConnectError(err, true, ownsSession),
      () => {
        this.conditions[ClientCondition.WatchLoop] = false;
      },
    );
  }

  /**
   * `createChannelWatchStream` creates a watch stream for a Channel.
   * @internal
   */
  private createChannelWatchStream(
    attachment: Attachment<Channel>,
    key: Key,
    ac: AbortController,
    onDisconnect: (err?: unknown) => void,
  ): Promise<[WatchStream, AbortController]> {
    // The session this stream belongs to, captured with the `clientId`
    // it is opened under: a late error must not deactivate a session that
    // a `keepalive` deactivate and a re-activation have since replaced.
    const ownsSession = this.captureSession();
    const stream = this.rpcClient.watch(
      {
        clientId: this.id!,
        heartbeatIntervalMs: this.watchHeartbeatIntervalMs,
        resources: [
          {
            resource: {
              case: 'channel',
              value: { channelKey: key },
            },
          },
        ],
      },
      {
        headers: {
          'x-shard-key': `${
            this.apiKey
          }/${attachment.resource.getFirstKeyPath()}`,
        },
        signal: ac.signal,
      },
    );

    logger.info(`[WP] c:"${this.getKey()}" watches p:"${key}"`);

    return runWatchStream(
      {
        stream,
        ac,
        isInit: (resp) => resp.body.case === 'initialization',
        heartbeatIntervalOf: watchHeartbeatInterval,
        onResponse: (resp) => this.handleWatchChannelResponse(attachment, resp),
        onStreamEnd: () => {
          logger.debug(`[WP] c:"${this.getKey()}" p:"${key}" stream ended`);
        },
        onError: (err) => {
          logger.debug(`[WP] c:"${this.getKey()}" p:"${key}" err:`, err);
        },
        onDisconnect,
        shouldIgnoreError: (err) => {
          if (err instanceof Error && err.name === 'AbortError') {
            logger.debug(`[WP] c:"${this.getKey()}" p:"${key}" stream aborted`);
            return true;
          }
          return false;
        },
      },
      (err) => this.handleConnectError(err, true, ownsSession),
      () => {
        this.conditions[ClientCondition.WatchLoop] = false;
      },
    );
  }

  /**
   * `handleWatchChannelResponse` handles the watch channel response from the server.
   * This method parses the protocol buffer response and updates the channel.
   * @internal
   */
  private handleWatchChannelResponse(
    attachment: Attachment<Channel>,
    resp: WatchResponse,
  ) {
    const channel = attachment.resource;

    if (resp.body.case === 'initialization') {
      for (const ri of resp.body.value.resourceInits) {
        if (ri.init.case === 'channelInit') {
          const { sessionCount, seq } = ri.init.value;
          if (channel.updateSessionCount(Number(sessionCount), Number(seq))) {
            channel.publish({
              type: ChannelEventType.Initialized,
              count: Number(sessionCount),
            });
          }
        }
      }
      return;
    }

    if (resp.body.case === 'event') {
      const watchEvent = resp.body.value;
      if (watchEvent.event.case === 'channelEvent') {
        const event = watchEvent.event.value.event;
        if (!event) return;

        // Handle broadcast events
        if (event.type === PbChannelEventType.BROADCAST) {
          const decoder = new TextDecoder();
          try {
            const payload = JSON.parse(decoder.decode(event.payload));
            channel.publish({
              type: ChannelEventType.Broadcast,
              clientID: event.publisher,
              topic: event.topic,
              payload,
            });
          } catch (err) {
            logger.error(
              `[WP] c:"${this.getKey()}" failed to parse broadcast payload:`,
              err,
            );
          }
          return;
        }

        // Handle count change events
        if (
          channel.updateSessionCount(
            Number(event.sessionCount),
            Number(event.seq),
          )
        ) {
          channel.publish({
            type: ChannelEventType.PresenceChanged,
            count: Number(event.sessionCount),
          });
        }
      }
    }
  }

  private handleWatchDocumentResponse<R, P extends Indexable>(
    attachment: Attachment<Document<R, P>>,
    resp: WatchResponse,
  ) {
    if (resp.body.case === 'initialization') {
      for (const ri of resp.body.value.resourceInits) {
        if (ri.init.case === 'documentInit') {
          attachment.resource.applyWatchInit(ri.init.value.clientIds);
        }
      }
      return;
    }

    if (resp.body.case === 'event') {
      const watchEvent = resp.body.value;
      if (watchEvent.event.case === 'docEvent') {
        const docEvent = watchEvent.event.value;
        if (docEvent.event?.type === PbDocEventType.DOCUMENT_CHANGED) {
          if (attachment.changeEventReceived !== undefined) {
            attachment.changeEventReceived = true;
          }
          return;
        }
        if (docEvent.event) {
          attachment.resource.applyDocEvent(
            docEvent.event.type,
            docEvent.event.publisher,
          );
        }
      }
    }
  }

  private deactivateInternal() {
    this.sessionGeneration++;
    this.status = ClientStatus.Deactivated;

    // Walk every live attachment, not just the ones `attachmentMap` still
    // names: an attachment a same-key attach evicted from the map is
    // unreachable by key, and leaving it here keeps its watch stream open and
    // its session lock held on a client the caller has deactivated. The map
    // is folded in too so teardown stays complete even if an attachment ever
    // reaches it without being registered as live.
    const pending = new Map(this.liveAttachments);
    for (const [key, attachment] of this.attachmentMap) {
      if (!pending.has(attachment)) {
        pending.set(attachment, key);
      }
    }
    for (const [attachment, key] of pending) {
      this.detachInternal(key, attachment);
      if (attachment.resource instanceof Document) {
        attachment.resource.applyStatus(DocStatus.Detached);
      } else if (attachment.resource instanceof Channel) {
        attachment.resource.applyStatus(ChannelStatus.Detached);
      }
    }
  }

  private detachInternal(
    key: Key,
    attachment: Attachment<Attachable> | undefined = this.attachmentMap.get(
      key,
    ),
  ) {
    // NOTE(hackerwins): If attachment is not found, it means that the document
    // has been already detached by another routine.
    // This can happen when detach or remove is called while the watch loop is
    // running.
    if (!attachment) {
      return;
    }
    // The state kept by key belongs to whichever attachment the key holds.
    // When a caller tears down an attachment the key no longer holds (a
    // same-key resource was attached since), only that attachment's own
    // resources go; the key's state stays with the newer one.
    const ownsKey = this.attachmentMap.get(key) === attachment;

    attachment.cancelWatchStream();
    // Tear down the `local-broadcast` subscription installed by
    // attachChannel, if any. Without this a re-attach would stack
    // duplicate handlers on the same channel.
    if (attachment.unsubscribeLocalBroadcast) {
      attachment.unsubscribeLocalBroadcast();
      attachment.unsubscribeLocalBroadcast = undefined;
    }
    // Tear down the persist-on-local-change subscription installed by
    // attachDocument, if any. Without this a re-attach would stack duplicate
    // persist handlers on the same document.
    if (attachment.unsubscribePersist) {
      attachment.unsubscribePersist();
      attachment.unsubscribePersist = undefined;
    }
    if (ownsKey) {
      this.persistStates.delete(this.storeKey(key));
      this.persistDisabled.delete(this.storeKey(key));
    }
    // Release the single-active-session lock installed by attachDocument on the
    // offline persistence path, so a later tab can take over the document.
    if (attachment.sessionLockHandle) {
      attachment.sessionLockHandle.release();
      attachment.sessionLockHandle = undefined;
    }
    if (attachment.resource instanceof Document) {
      // Take the re-issue claim if the document minted operation tickets
      // while it was attached: those tickets are in the document this key
      // names, so the actor's lamports there are no longer free for a later
      // document of the key to re-issue onto. One that minted nothing leaves
      // the claim alone. See `claimReissue`.
      //
      // The actor comes from this client, not from the document: a detach
      // resets the document's own actor to the initial one
      // (`applyStatus(Detached)`) before this runs.
      const actor = this.actorID ?? this.id;
      if (actor && attachment.resource.hasMintedOperations()) {
        this.markReissueClaim(actor, key);
      }
      attachment.resource.resetOnlineClients();
    }
    if (ownsKey) {
      this.attachmentMap.delete(key);
    }
    // Unconditional: this attachment is torn down whether or not the key
    // still points at it, so teardown must stop seeing it either way.
    this.liveAttachments.delete(attachment);
  }

  /**
   * `retryAfterTokenRefresh` runs `send` and answers `ErrUnauthenticated` by
   * asking `authTokenInjector` for a new token and running it once more.
   *
   * The token goes stale on a long-lived client: it is only replaced when a
   * request is refused, and an idle client, or one whose device slept, sends
   * none. The loops recover from that on their own, but an attach is a single
   * call, and rethrowing the 401 after the refresh left the app to retry an
   * attach it already holds a good token for. Apps did not: a document stayed
   * unopened until a reload. `activate` asks for a token right before it
   * sends, but the injector can still hand over one the server refuses, such
   * as a cached token that has just expired, and a client that failed to
   * activate stayed inactive the same way.
   *
   * Resending is safe. For `ActivateClient`, the server consults the auth
   * webhook before it registers the client, so a refused activation wrote
   * nothing. For an attach, it does so before it touches the document, except
   * when it rebinds a schema: that check runs after the document row and the
   * client's attaching mark are written. A resend reuses both
   * (`clients.AttachDocument` skips `TryAttaching` for a document already
   * attaching), as an app-driven retry always did.
   *
   * `assertSession` runs before the refresh and again before the resend, so
   * a session that went away asks for no token and sends nothing; its throw
   * abandons the call. A rejection from the injector is thrown, as
   * `handleConnectError` does for a single call, and so is whatever the
   * resend throws; the rejection and a second 401 are marked in
   * {@link tokenRetryHandled} for the caller's `catch`.
   */
  private async retryAfterTokenRefresh<T>(
    send: () => Promise<T>,
    assertSession: () => void,
  ): Promise<T> {
    try {
      return await send();
    } catch (err) {
      if (
        !this.authTokenInjector ||
        !isErrorCode(err, Code.ErrUnauthenticated)
      ) {
        throw err;
      }

      assertSession();
      try {
        await this.refreshAuthToken(errorMetadataOf(err).reason, false);
      } catch (refreshErr) {
        throw markTokenRetryHandled(refreshErr);
      }
      assertSession();
      try {
        return await send();
      } catch (resendErr) {
        throw isErrorCode(resendErr, Code.ErrUnauthenticated)
          ? markTokenRetryHandled(resendErr)
          : resendErr;
      }
    }
  }

  /**
   * `pushWithPresenceBase` sends a pack built by `build` and answers
   * `ErrPresenceBaseUnavailable` by resending it once with the presence put
   * back in full.
   *
   * The server had no base to fold the pack's presence patch into -- evicted,
   * restarted, or moved to another shard -- and stored none of the pack. An
   * expected signal, not a failure. Every request that pushes a pack goes
   * through here, not just push-pull: a queue restored from offline
   * persistence can still hold patches minted in an earlier session, and the
   * next request it rides out on is an attach. Without the retry that attach
   * fails, and fails again on every try, because the pack never changes.
   *
   * The retry carries its own base, so it cannot hit the same error twice.
   */
  private async pushWithPresenceBase<R, P extends Indexable, T>(
    doc: Document<R, P>,
    build: () => PbChangePack,
    send: (pack: PbChangePack) => Promise<T>,
  ): Promise<T> {
    const ownsSession = this.captureSession();
    try {
      return await send(build());
    } catch (err) {
      if (
        !ownsSession() ||
        !isErrorCode(err, Code.ErrPresenceBaseUnavailable)
      ) {
        throw err;
      }

      logger.info(
        `[PP] c:"${this.getKey()}" d:"${doc.getKey()}" presence base ` +
          `unavailable; resending with a full presence`,
      );
      doc.restorePresencePatches();
      return await send(build());
    }
  }

  private async syncInternal<R, P extends Indexable>(
    attachment: Attachment<Attachable>,
    syncMode?: SyncMode,
  ): Promise<Attachable> {
    const { resource } = attachment;

    // Handle channel heartbeat
    if (resource instanceof Channel) {
      const isFirstCall = !resource.getSessionID();
      // A channel heartbeats on an inactive client by design, so the capture
      // must not read Deactivated as a lost session; teardown bumps the
      // generation, which it does read. See `captureSession`.
      const ownsSession = this.captureSession(true);
      const ownsAttachment = () =>
        ownsSession() &&
        !attachment.isDetaching() &&
        this.attachmentMap.get(resource.getKey()) === attachment;
      if (!ownsAttachment()) {
        return resource;
      }
      try {
        const res = await this.rpcClient.refreshChannel(
          {
            clientId: this.id ?? '',
            channelKey: resource.getKey(),
            sessionId: resource.getSessionID() ?? '',
            // First-call only — these fields are ignored by the server
            // once a session_id is established.
            clientKey: isFirstCall ? this.key : '',
            metadata: isFirstCall ? this.metadata : {},
          },
          {
            headers: {
              'x-shard-key': `${this.apiKey}/${resource.getFirstKeyPath()}`,
            },
          },
        );

        // Teardown can finish and activation can clear `deactivating`
        // before this response arrives. Check both the lifecycle and the
        // attachment before applying first-call or heartbeat state.
        if (!ownsAttachment()) {
          return resource;
        }
        if (isFirstCall) {
          // Server has just activated the client and attached the channel.
          // Only adopt the server-issued client_id when we don't already
          // have one. If the client was already activated (e.g. via
          // `client.activate()` or a previous channel's first-call), keep
          // our existing id so prior document attachments stay valid.
          if (res.clientId && !this.id) {
            this.id = res.clientId;
            // Channel activation carries no stable actor, so fall back to the
            // session id. Without this a channel-first client leaves actorID
            // undefined, so a later document attach stamps the session id while
            // getActorID() returns undefined, contradicting its contract.
            this.actorID = res.clientId;
            this.status = ClientStatus.Activated;
            resource.setActor(res.clientId);
          } else if (this.id) {
            resource.setActor(this.id);
          }
          // Defer the Attached transition until a real session_id arrives.
          // If the server replies with empty `sessionId` (protocol drift,
          // partial response) the channel stays Detached and the next tick
          // re-enters the first-call branch instead of flapping through
          // an Attached state with no session.
          if (res.sessionId) {
            resource.setSessionID(res.sessionId);
            attachment.resourceID = res.sessionId;
            resource.applyStatus(ChannelStatus.Attached);
          }

          // Realtime channels need a watch stream; open it now that
          // this.id is populated. `runWatchLoop` is idempotent against
          // re-entry via `attachment.watchStream`, so no global flag check
          // is needed (and using a global flag would silently block any
          // subsequent attachment from opening its own stream).
          if (attachment.syncMode === SyncMode.Realtime) {
            this.runWatchLoop(resource.getKey()).catch((err) => {
              logger.error(
                `[WP] c:"${this.getKey()}" failed to start watch for p:"${resource.getKey()}":`,
                err,
              );
            });
          }
        }

        const prevCount = resource.getSessionCount();
        if (resource.updateSessionCount(Number(res.sessionCount), 0)) {
          if (resource.getSessionCount() !== prevCount) {
            resource.publish({
              type: ChannelEventType.PresenceChanged,
              count: resource.getSessionCount(),
            });
          }
        }
        attachment.updateHeartbeatTime();

        logger.debug(
          `[RP] c:"${this.getKey()}" refreshes p:"${resource.getKey()}" mode:${attachment.syncMode}`,
        );
      } catch (err) {
        // In particular, an expired old session must not clear the session
        // of a Channel object that the app has already attached again.
        if (!ownsAttachment()) {
          return resource;
        }
        if (isErrorCode(err, Code.ErrSessionNotFound)) {
          // Server has reclaimed our session (TTL expiry, restart, etc.).
          // Clear local sessionID so the next tick re-enters the first-call
          // branch and re-attaches transparently. Do not surface to caller.
          logger.info(
            `[RP] c:"${this.getKey()}" session expired for p:"${resource.getKey()}", re-attaching`,
          );
          resource.setSessionID('');
          attachment.resourceID = '';
          return resource;
        }

        // Surface the failure to channel subscribers so React layers can
        // render an error state. Any subsequent successful event implies
        // recovery — there is no separate "recovered" event. Skip the
        // publish during teardown so a spurious error badge doesn't flash
        // on the way out (mirrors the deactivate guard in the success path).
        if (!this.deactivating && !attachment.isDetaching()) {
          resource.publish({
            type: ChannelEventType.SyncError,
            error: err,
            method: 'RefreshChannel',
          });
        }

        logger.error(`[RP] c:"${this.getKey()}" err :`, err);
        throw err;
      }
      return resource;
    }

    // Handle Document sync
    const doc = resource as Document<R, P>;
    const { resourceID: docID } = attachment;
    const ownsSession = this.captureSession();
    const ownsAttachment = () =>
      ownsSession() && this.attachmentMap.get(doc.getKey()) === attachment;
    if (!ownsAttachment()) {
      return doc;
    }

    // The pack the request actually carried: the builder records it, so a
    // presence-base retry leaves the log line below reporting the resent one.
    let reqPack!: ChangePack<P>;
    const pushOnly = syncMode === SyncMode.RealtimePushOnly;
    try {
      const res = await this.pushWithPresenceBase(
        doc,
        () => {
          reqPack = doc.createChangePack();
          return converter.toChangePack(reqPack);
        },
        (changePack) =>
          this.rpcClient.pushPullChanges(
            {
              clientId: this.id!,
              documentId: docID,
              changePack,
              pushOnly,
              disableGc: attachment.disableGC,
            },
            { headers: { 'x-shard-key': `${this.apiKey}/${doc.getKey()}` } },
          ),
      );

      // Another sync can reject Promise.all and release the task queue
      // while this request is still pending. Never apply its pack to a
      // document that has since been detached or attached again.
      if (!ownsAttachment()) {
        return doc;
      }
      const respPack = converter.fromChangePack<P>(res.changePack!);

      // NOTE(chacha912, hackerwins): A request sent with PushPull, e.g. an
      // explicit sync(doc), still pulls while the document is in PushOnly or
      // SyncOff. Ignore any remote state it brings back, a snapshot included:
      // the server seq stays put, so the skipped state is pulled again once
      // realtime sync resumes. The push itself did land, so still take the
      // client seq ack rather than push the same changes again — along with
      // the pack's metadata (compaction epoch, removal flag), which describes
      // the document rather than the content being skipped.
      //
      // The response to a push-only request is a push ack as well, even
      // though it carries no changes: the server still attaches the minimum
      // version vector, and applying that would garbage-collect tombstones
      // while the changes anchored on them are precisely what this document
      // has not pulled yet. Those changes arrive on the first full pull after
      // the pause and are applied before that pull's vector collects anything;
      // collecting here instead leaves the document unable to apply them
      // ("cannot find node"), stuck on a pack the server redelivers forever.
      // Judged by the mode the request was sent in, not the mode now: the
      // mode can change while the request is in flight, and it is the
      // request that decided whether anything was pulled.
      //
      // The pack's content does not enter the decision. A reply with neither
      // changes nor a snapshot still carries the version vector, and an
      // explicit `sync(doc)` sends PushPull regardless of the attachment mode
      // (see `sync`), so keying on content would let that empty reply reach
      // `garbageCollect` on a document that is paused mid-composition — the
      // very collection this guard exists to prevent. While a document is in
      // PushOnly/SyncOff nothing of the reply but the push ack is taken.
      //
      // A pause the caller has asked for but the task queue has not run yet
      // counts as well (`pendingPullPauses`): this request may be the very
      // sync the switch is waiting behind. Not for a `Manual` document,
      // though. Dropping is only safe while something still re-drives the
      // pull: `Realtime` has the re-arm below, and `Polling` has its own
      // interval timer (`updateHeartbeatTime` just below starts the next
      // tick). `Manual` has neither — `needRealtimeSync` returns false for it
      // unconditionally, so the sync loop never visits the document and the
      // re-arm is a no-op — and the only request in flight there is an
      // explicit `sync(doc)` the caller made by hand. Dropping its pack would
      // resolve that call having silently discarded the state it asked for,
      // with nothing left to pull it again.
      const modeDropsRemoteState =
        pushOnly ||
        attachment.syncMode === SyncMode.RealtimePushOnly ||
        attachment.syncMode === SyncMode.RealtimeSyncOff;
      const dropsRemoteState =
        modeDropsRemoteState ||
        (attachment.pendingPullPauses > 0 &&
          attachment.syncMode !== SyncMode.Manual);
      if (dropsRemoteState) {
        doc.acknowledgePushedChanges(respPack);

        // A pack dropped only for a pause that has not run yet still has to be
        // re-pulled, and in `Realtime` nothing else re-drives it: the sync loop
        // cleared `changeEventReceived` before driving this very sync, and a
        // switch that never lands (it rejects because the client deactivated or
        // the document detached while it waited, or the caller gave up on it)
        // leaves the mode in Realtime with no pending event. Re-arm the flag
        // so the next tick pulls again. Idempotent either way: a pause that
        // does land makes `needRealtimeSync` ignore the flag, and the resume
        // to Realtime sets it again. `Polling` does not read the flag — its
        // interval timer re-drives the pull — and `Manual` never gets here,
        // because a pending pause alone does not drop its pack.
        if (
          !modeDropsRemoteState &&
          attachment.changeEventReceived !== undefined
        ) {
          attachment.changeEventReceived = true;
        }
      } else {
        doc.applyChangePack(respPack);
      }
      attachment.updateHeartbeatTime();

      // Whether the response actually moved the root. A dropped pack does not:
      // it only takes the push ack, which leaves the document exactly where the
      // pure push-ack branches below expect it.
      const movedRoot =
        !dropsRemoteState && (respPack.hasChanges() || respPack.hasSnapshot());

      // Re-persist after a successful sync when a store is configured. A push
      // that is merely acked (nothing pulled, or a pulled pack dropped because
      // the document is in PushOnly/SyncOff) advances the checkpoint and
      // drops the pushed changes from `localChanges` without emitting any
      // Remote/Snapshot event, so the event-driven persist alone would leave
      // the stored envelope holding already-pushed changes and a stale
      // checkpoint until the next local edit. This is a full overwrite (not an
      // append), so it does not grow unbounded. Errors are logged, not thrown.
      if (this.store) {
        const storeKey = this.storeKey(doc.getKey());
        const onError = (err: unknown) =>
          logger.error(
            `[PS] c:"${this.getKey()}" persist-on-sync d:"${doc.getKey()}" ` +
              `failed:`,
            err,
          );
        // Folds everything the document holds into a fresh snapshot and
        // rebases the log accounting onto it.
        const reSnapshot = () => {
          const snapshot = this.snapshotWithinBudget(doc, storeKey);
          const state = this.persistStates.get(storeKey);
          if (state && snapshot) {
            state.snapshotBytes = snapshot.length;
            state.logBytes = 0;
            state.changeCount = 0;
            state.poisoned = false;
            state.lastAppendedClientSeq = doc
              .getPendingChangesAfter(0)
              .reduce(
                (max, pending) => Math.max(max, pending.clientSeq),
                doc.getCheckpoint().getClientSeq(),
              );
          }
          if (snapshot) {
            this.persistSnapshotOrPoison(storeKey, snapshot, onError);
          }
        };

        if (movedRoot) {
          // The response moved the root, and the append log holds *local*
          // changes only — nothing in it carries remote content. Writing meta
          // alone would advance the persisted `serverSeq` past a root the
          // store never received, so the server would never resend those
          // changes and this replica would lose them permanently while
          // claiming to hold them. A snapshot is the only thing that records
          // them.
          //
          // Cost: a pull re-serializes the document. That is the price of a
          // local-only log; persisting remote changes incrementally as well
          // would avoid it and is the natural follow-up.
          reSnapshot();
        } else {
          // A pure push-ack. Which write is correct turns on `poisoned`, and
          // that flag is only ever raised from an append's *rejection*
          // callback — with a real async store an append that is going to
          // fail can still be in flight when the sync response lands. Sampling
          // it now would read a healthy log, pick the cheap header write, and
          // queue it over the hole that append is about to leave. So decide
          // once the writes already queued for this key have settled; both
          // candidate writes chain onto that same queue anyway, so waiting
          // reorders nothing.
          const decide = () => {
            // A removal learned from this very sync has already dropped the
            // envelope by now; re-writing it here would resurrect an entry
            // pointing at a server row that no longer exists.
            if (doc.getStatus() === DocStatus.Removed) {
              return;
            }
            if (this.persistStates.get(storeKey)?.poisoned) {
              // The log has a hole: the change that failed to append lives
              // only in memory. Writing the header would put the persisted
              // `serverSeq` past content the store does not hold — and since
              // it is our own acked change, the server will never resend it.
              // Repair with a snapshot, which embeds the whole pending queue.
              //
              // The repair-on-next-edit path cannot cover this: a sync, or a
              // tab close, gets there first.
              reSnapshot();
            } else {
              // A healthy log: the root did not move, so the cheap header
              // write is both sufficient and correct.
              this.saveMetaToStore(storeKey, doc.metaToBytes(), onError);
            }
          };
          const queued = this.persistQueues.get(storeKey);
          if (queued) {
            void queued.then(decide, decide);
          } else {
            decide();
          }
        }
      }

      // The push the server rejected is behind us, so let the sync loop take
      // this document again. Reaching here from an explicit `client.sync(doc)`
      // is the way back for a document parked by a size rejection. Cleared
      // before `synced` is published, as the refusal is recorded before
      // `sync-failed`: a subscriber that deactivates from the event must see
      // the document as one a keepalive deactivate may detach.
      attachment.clearWriteRejected();
      attachment.clearPushRefused();

      attachment.resource.publish([
        {
          type: DocEventType.SyncStatusChanged,
          value: DocSyncStatus.Synced,
        },
      ]);

      // NOTE(chacha912): If a document has been removed, watchStream should
      // be disconnected to not receive an event for that document.
      if (doc.getStatus() === DocStatus.Removed) {
        this.detachInternal(doc.getKey());
        // And drop the persisted entry, as `remove()` and `detachDocument()`
        // do. Learning of the removal from a sync is the third way a document
        // can end, and the only one that used to leave the envelope behind: it
        // carries a `serverSeq` for a row that no longer exists, so the next
        // attach under the same client key is rejected for presenting a
        // checkpoint ahead of the server. Only `ErrEpochMismatch` is recovered
        // on the store path, so that error escapes attach and the app has no
        // route back short of clearing its own store.
        await this.removeFromStore(doc.getKey());
      }

      const key = doc.getKey();
      const remoteSize = respPack.getChangeSize();
      logger.info(
        `[PP] c:"${this.getKey()}" sync d:"${key}", push:${reqPack.getChangeSize()} pull:${remoteSize} cp:${respPack
          .getCheckpoint()
          .toTestString()}`,
      );

      return doc;
    } catch (err) {
      if (!ownsAttachment()) {
        return doc;
      }

      // The server refused to store what was pushed, and will refuse it again:
      // the push is not retried for these codes, and the sync loop parks this
      // document. `sync-failed` alone cannot be told apart from a network
      // blip, so report the reason too. Both happen here, next to the status
      // the app already gets, so they cover the sync loop, an explicit
      // `sync(doc)` and a Manual-mode document alike.
      //
      // The refusal is recorded for a keepalive deactivate, which leaves the
      // document out of its detaches. It is not the loop's park: only the loop
      // parks, as before, so a push refused off the loop does not change what
      // the loop does with the document later. The record goes first, before
      // any event: a subscriber that deactivates from `sync-failed` must
      // already see it.
      const rejection = unretryableWriteCodes.find((code) =>
        isErrorCode(err, code),
      );
      if (rejection) {
        attachment.markPushRefused();
      }
      doc.publish([
        {
          type: DocEventType.SyncStatusChanged,
          value: DocSyncStatus.SyncFailed,
        },
      ]);
      if (rejection) {
        doc.publish([
          {
            type: DocEventType.WriteRejected,
            value: {
              code: rejection,
              reason: (err as ConnectError).rawMessage,
              method: 'PushPull',
            },
          },
        ]);
      }

      logger.error(`[PP] c:"${this.getKey()}" err :`, err);
      throw err;
    }
  }

  /**
   * `handleConnectError` handles the given error. If the given error can be
   * retried after handling, it returns true. `inRetryLoop` is true for the
   * loops that retry on their own (sync, Watch, broadcast retries): their
   * 401s skip the token refresh while it backs off, and a refresh that
   * rejects does not throw.
   *
   * `ownsSession` reports whether the caller's session is still the live one
   * (see {@link captureSession}). Only `ErrClientNotActivated` /
   * `ErrClientNotFound` consult it, because only they tear the client down:
   * a late error from a session a `keepalive` deactivate already closed must
   * not deactivate the session that replaced it.
   */
  private async handleConnectError(
    err: any,
    inRetryLoop = false,
    ownsSession: () => boolean = () => true,
  ): Promise<boolean> {
    if (!(err instanceof ConnectError)) {
      return false;
    }

    // NOTE(hackerwins): If the error is 'ErrDocumentSizeExceedsLimit' or
    // 'ErrChangeTooLarge', the server refused to store the pushed changes and
    // will refuse the same pack again: the size gate re-evaluates it on every
    // attempt and nothing the client resends changes its verdict. Retrying
    // also blocks pulls, because push and pull share one `PushPull` RPC. So
    // report it as not retryable; `syncInternal` publishes a `write-rejected`
    // event carrying the code so the app can say why. This is checked ahead of
    // the generic retry block below because the server sends both as
    // `ResourceExhausted`.
    //
    // The sync loop never consults this for a document rejection — it parks
    // that one attachment itself (see `runSyncLoop`) rather than letting the
    // error reach the client-wide handler, which would stop the loop for every
    // other document and for the channel heartbeats.
    if (unretryableWriteCodes.some((code) => errorCodeOf(err) === code)) {
      return false;
    }

    // NOTE(emplam27): If the error is 'ErrTooManySubscribers' it means,
    // that the document has reached the maximum number of allowed subscriptions.
    // In this case, the client should retry the connection. It is not logged
    // here: the Watch stream reconnects about every second while the document
    // is over the limit, and each attempt would log again.
    //
    // The server sends the project limit errors as `ResourceExhausted`, so they
    // are checked ahead of the generic retry block below; otherwise its retry
    // answer would hide the attachment limit's non-retry answer.
    if (errorCodeOf(err) === Code.ErrTooManySubscribers) {
      return true;
    }

    // NOTE(emplam27): If the error is 'ErrTooManyAttachments' it means,
    // that the client has reached the maximum number of allowed attachments.
    // In this case, the client should remove some attachments.
    if (errorCodeOf(err) === Code.ErrTooManyAttachments) {
      return false;
    }

    // NOTE(hackerwins): These errors are retryable.
    // Connect guide indicates that for error codes like `ResourceExhausted` and
    // `Unavailable`, retries should be attempted following their guidelines.
    // Additionally, `Unknown` and `Canceled` are added separately as it
    // typically occurs when the server is stopped.
    if (
      err.code === ConnectCode.Canceled ||
      err.code === ConnectCode.Unknown ||
      err.code === ConnectCode.ResourceExhausted ||
      err.code === ConnectCode.Unavailable
    ) {
      return true;
    }

    // NOTE(chacha912): If the error is `Unauthenticated`, it means that the
    // token is invalid or expired. In this case, the client gets a new token
    // from the `authTokenInjector` and retries the api call.
    if (errorCodeOf(err) === Code.ErrUnauthenticated) {
      if (this.authTokenInjector) {
        await this.refreshAuthToken(errorMetadataOf(err).reason, inRetryLoop);
      }
      return true;
    }

    // NOTE(hackerwins): If the error is 'ErrEpochMismatch', it means the
    // document has been compacted and the client's checkpoint is stale.
    // The sync loop should stop, and the user must detach and reattach.
    if (errorCodeOf(err) === Code.ErrEpochMismatch) {
      return false;
    }

    // NOTE(hackerwins): Some errors should fix the state of the client.
    if (
      errorCodeOf(err) === Code.ErrClientNotActivated ||
      errorCodeOf(err) === Code.ErrClientNotFound
    ) {
      // Only the session the failed request belonged to may be torn down. A
      // `keepalive` deactivate deactivates the client synchronously, outside
      // the task queue, so every in-flight task and loop can come back to a
      // client the app has since activated again under a new `clientId`; the
      // server's "no such client" is about the id that is already gone.
      if (ownsSession()) {
        this.deactivateInternal();
      }
    }

    return false;
  }

  /**
   * `refreshAuthToken` asks `authTokenInjector` for a new token after a 401.
   *
   * For a loop, a rejection is treated as transient: the previous token is
   * kept and the loop is still told to retry. Letting it through would throw
   * it from inside the loops' `catch` blocks, so the sync loop would never
   * schedule its retry and the Watch stream would never reconnect, with no
   * event left for the app. Each failure in a row doubles the wait before
   * the injector is called again (`authRefreshDelay`); a loop's 401 that
   * arrives sooner skips it, and the loop's retry waits until then, but at
   * most 5s for it (`loopRetryDelay`). A one-shot call (`inRetryLoop` false)
   * always calls it and gets its rejection thrown, as before this change:
   * the app retried on purpose, the token API may be back, and the
   * injector's error is how the app learns why it failed.
   *
   * Each 401 makes its own call, as before; they do not join one call, since
   * an injector that never settles would then hold every later 401 too. A
   * call that settles after a later one already set its token neither sets
   * its own nor changes the backoff, so an older token never overrides a
   * newer one, and a call still pending when the client activates again does
   * not override the new session's token. A call is not dropped just because
   * a later one is still pending: with a slow token API, the loops' calls
   * would then keep dropping each other. 401s that arrive together, such as
   * the sync loop's and the Watch streams' when the token expires, count as
   * one failure.
   */
  private async refreshAuthToken(
    reason: string | undefined,
    inRetryLoop: boolean,
  ): Promise<void> {
    if (inRetryLoop && Date.now() < this.authRefreshRetryAt) {
      return;
    }

    const generation = ++this.authRefreshGeneration;
    const failures = this.authRefreshFailures;
    try {
      const token = await this.authTokenInjector!(reason);
      if (generation > this.authTokenGeneration) {
        this.authTokenGeneration = generation;
        this.setAuthToken(token);
        this.authRefreshFailures = 0;
        this.authRefreshRetryAt = 0;
      }
    } catch (err) {
      markInjectorError(err);
      logger.error(`[AT] c:"${this.getKey()}" token refresh failed:`, err);
      if (
        generation > this.authTokenGeneration &&
        this.authRefreshFailures === failures
      ) {
        this.authRefreshFailures = failures + 1;
        this.authRefreshRetryAt = Date.now() + authRefreshDelay(failures + 1);
      }
      if (!inRetryLoop) {
        throw err;
      }
    }
  }

  /**
   * `loopRetryDelay` returns how long a retry waits after `err`: its own
   * `delay`, or, for a 401, until the next token refresh may run if that is
   * later, so the retry does not just resend a refused token, but no longer
   * than `AuthRetryMaxWaitMs`. Other errors keep their own delay: a method the
   * auth webhook does not guard still works with the refused token.
   */
  private loopRetryDelay(err: unknown, delay: number): number {
    if (!isErrorCode(err, Code.ErrUnauthenticated)) {
      return delay;
    }
    const backoff = Math.min(
      this.authRefreshRetryAt - Date.now(),
      AuthRetryMaxWaitMs,
    );
    return Math.max(delay, backoff);
  }

  /**
   * `trackSync` registers an in-flight sync on its attachment so that
   * `Attachment.waitForSyncComplete` can see it, and clears it once the sync
   * settles. It returns the original promise untouched, so the caller keeps
   * both the result and the failure.
   *
   * The sync loop registers its own syncs; this covers the hand-driven
   * `Client.sync`, which used to be invisible to every caller that waits for
   * an in-flight sync before touching the change queue — `detachDocument` and
   * `resync`, both of which would otherwise act on a queue a live `PushPull`
   * is about to rewrite by checkpoint.
   */
  private trackSync<T>(attachment: Attachment<any>, sync: Promise<T>) {
    // What is registered must never reject on its own: nothing awaits it
    // except `waitForSyncComplete`, so a rejection would surface as an
    // unhandled rejection. The failure stays on the promise we hand back.
    const settled = sync.then(
      () => {},
      () => {},
    );
    attachment.setSyncPromise(settled);
    settled.then(() => attachment.clearSyncPromise());
    return sync;
  }

  /**
   * `captureSession` captures the session (activation) the caller belongs to
   * and returns a predicate reporting whether the client is still in it.
   *
   * A `keepalive` deactivate tears the client down in the same tick, outside
   * the task queue, so a task or loop that is mid-flight can come back to a
   * deactivated client — or, if the app activated it again meanwhile, to a
   * different session under a new `clientId`. Recovery driven by the old
   * session's errors would then be applied to the new one.
   *
   * A channel-first client has no id until its first refresh succeeds. That
   * initial lifecycle still owns its errors. The generation invalidates it
   * on teardown, including when a later activation receives the same id.
   *
   * `allowInactive` captures a session that does not require the client to be
   * activated. Channels attach and heartbeat on an inactive client by design —
   * `RefreshChannel` lazy-activates it server-side — so for them a Deactivated
   * status is not evidence that the session went away; only a teardown (which
   * bumps the generation) or one in progress is.
   *
   * Call it where the request's `clientId` is read, so the captured id is the
   * one the request actually carries.
   */
  private captureSession(allowInactive = false): () => boolean {
    const sessionID = this.id;
    const generation = this.sessionGeneration;
    const wasDeactivating = this.deactivating;
    return () => {
      if (generation !== this.sessionGeneration) {
        return false;
      }
      if (allowInactive || sessionID === undefined) {
        // A teardown already under way at capture time is the lifecycle this
        // caller was handed — a `keepalive` deactivate leaves the flag set
        // until the next activation — so only one that starts afterwards
        // invalidates it. One that finishes bumps the generation above.
        return wasDeactivating || !this.deactivating;
      }
      return this.isActive() && this.id === sessionID;
    };
  }

  /**
   * `enqueueTask` enqueues the given task to the task queue.
   */
  private enqueueTask(task: () => Promise<any>): Promise<any> {
    return new Promise((resolve, reject) => {
      this.taskQueue.push(() => task().then(resolve).catch(reject));

      if (!this.processing) {
        this.processNext();
      }
    });
  }

  /**
   * `processNext` processes the next task in the task queue. This method is
   * part of enqueueTask.
   */
  private async processNext() {
    if (this.taskQueue.length === 0) {
      this.processing = false;
      return;
    }

    try {
      this.processing = true;
      const task = this.taskQueue.shift()!;
      await task();
    } catch {
      logger.error(`[TQ] c:"${this.getKey()}" process failed, id:"${this.id}"`);
    }

    this.processNext();
  }
}
