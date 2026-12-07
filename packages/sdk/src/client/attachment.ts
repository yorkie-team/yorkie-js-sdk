/*
 * Copyright 2025 The Yorkie Authors. All rights reserved.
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

import { SyncMode } from '@yorkie-js/sdk/src/client/client';
import { Attachable } from './attachable';
import { Document } from '@yorkie-js/sdk/src/document/document';
import { SessionLockHandle } from '@yorkie-js/sdk/src/client/session-lock';

/**
 * `WatchStream` represents a stream that watches the changes of a resource.
 * Uses the unified Watch RPC: AsyncIterable<WatchResponse>
 */
export type WatchStream = AsyncIterable<unknown>;

/**
 * `WatchStreamCreator` is a function type that creates a watch stream for a resource.
 * It takes an onDisconnect callback and the owned abort controller, and
 * returns a promise that resolves to a tuple of
 * [WatchStream, AbortController] for managing the stream lifecycle.
 */
export type WatchStreamCreator = (
  onDisconnect: (err?: unknown) => void,
  abortController: AbortController,
) => Promise<[WatchStream, AbortController]>;

/**
 * `Attachment` is a class that manages the state of an attachable resource (Document or Presence).
 */
export class Attachment<R extends Attachable> {
  resource: R;
  /**
   * For Documents: the document's resourceID, available at attach time.
   * For Channels: the server-issued session_id. Starts empty and is
   * populated after the first `RefreshChannel` first-call response.
   */
  resourceID: string;
  syncMode?: SyncMode;
  changeEventReceived?: boolean;
  /**
   * `pendingPullPauses` counts `Client.changeSyncMode` calls that stop pulling
   * (`RealtimePushOnly` or `RealtimeSyncOff`) and have not run yet. The switch
   * itself waits on the client task queue, behind a sync that may already
   * have pulled; the response guard reads this so that pull is dropped as
   * soon as the caller asks for the pause.
   *
   * A pull dropped for this count alone is always re-driven: in `Realtime` the
   * guard re-arms `changeEventReceived`, so it is pulled again even if the
   * switch behind it never lands, and in `Polling` the interval timer pulls at
   * the next tick. In `Manual` neither holds — `needRealtimeSync` returns
   * false for it unconditionally, so the sync loop never revisits the document
   * and the re-arm would be a no-op — so the guard does not drop on this count
   * for a Manual document at all. Documents only.
   */
  pendingPullPauses = 0;
  lastHeartbeatTime: number;
  pollInterval: number;
  pollIntervalPinned: boolean;
  /**
   * `disableGC` is set when the document was attached with
   * `{ disableGC: true }`. The client sets the matching wire field on
   * every PushPullChanges so the server can skip minVV tracking and
   * omit the response VersionVector. Documents only.
   */
  disableGC: boolean;
  /**
   * `disablePresence` mirrors the server-fixated value returned by the
   * attach response. `pushPullChanges` does **not** read this — the
   * `disable_presence` wire field is request-only (set on the first
   * attach, ignored thereafter on the server side). Carried here for
   * devtools / debugging visibility. Documents only.
   */
  disablePresence: boolean;
  /**
   * `unsubscribeLocalBroadcast` is set by `attachChannel` when it forwards
   * a Channel's `local-broadcast` events to the RPC client, and consumed
   * by `detachInternal` so the subscription does not survive a detach.
   * Without this, re-attaching a channel accumulates duplicate handlers
   * on each attach cycle.
   */
  unsubscribeLocalBroadcast?: () => void;
  /**
   * `unsubscribePersist` is set by `attachDocument` when the client has an
   * offline `store` configured: it holds the unsubscribe for the local-change
   * subscription that persists `doc.toBytes()`. `detachInternal` tears it down
   * so the subscription does not survive a detach and re-attaches do not
   * accumulate duplicate persist handlers. Documents only.
   */
  unsubscribePersist?: () => void;
  /**
   * `sessionLockHandle` is set by `attachDocument` on the offline persistence
   * path (a `store` is configured): it holds the single-active-session lock for
   * this document key. `detachInternal` releases it so a later tab can take over.
   * Documents only.
   */
  sessionLockHandle?: SessionLockHandle;

  private reconnectStreamDelay: (err?: unknown) => number;
  private cancelled: boolean;
  private watchStream?: WatchStream;
  private watchLoopTimerID?: ReturnType<typeof setTimeout>;
  private watchAbortController?: AbortController;
  private syncPromise?: Promise<void>;
  private _detaching = false;
  private _writeRejected = false;
  private _pushRefused = false;

  constructor(
    reconnectStreamDelay: (err?: unknown) => number,
    resource: R,
    resourceID: string = '',
    syncMode?: SyncMode,
    pollInterval: number = 0,
    pollIntervalPinned: boolean = false,
    disableGC: boolean = false,
    disablePresence: boolean = false,
  ) {
    this.reconnectStreamDelay = reconnectStreamDelay;
    this.resource = resource;
    this.resourceID = resourceID;
    this.syncMode = syncMode;
    this.changeEventReceived = syncMode !== undefined ? false : undefined;
    // Initialize to 0 so `needSync`/`needRealtimeSync` return true on the
    // very first tick. Otherwise the first heartbeat is delayed by one full
    // poll interval — channels would show stale sessionCount until then.
    this.lastHeartbeatTime = 0;
    this.pollInterval = pollInterval;
    this.pollIntervalPinned = pollIntervalPinned;
    this.disableGC = disableGC;
    this.disablePresence = disablePresence;
    this.cancelled = false;
  }

  /**
   * `changeSyncMode` changes the sync mode of the document.
   */
  public changeSyncMode(syncMode: SyncMode) {
    this.syncMode = syncMode;
  }

  /**
   * `needRealtimeSync` returns whether the resource needs to be synced in real time.
   * Only applicable to Document resources with syncMode defined.
   */
  public needRealtimeSync(): boolean {
    if (this.syncMode === SyncMode.RealtimeSyncOff) {
      return false;
    }

    if (this.syncMode === SyncMode.RealtimePushOnly) {
      return this.resource.hasLocalChanges();
    }

    if (this.syncMode === SyncMode.Polling) {
      // Time-based: pull at every poll interval, regardless of local changes.
      return Date.now() - this.lastHeartbeatTime >= this.pollInterval;
    }

    return (
      this.syncMode !== SyncMode.Manual &&
      (this.resource.hasLocalChanges() || (this.changeEventReceived ?? false))
    );
  }

  /**
   * `needSync` determines if the attachment needs sync.
   * This includes both document sync and presence heartbeat.
   */
  public needSync(heartbeatInterval: number): boolean {
    // For Document: check if realtime sync is needed
    if (this.resource instanceof Document) {
      return this.needRealtimeSync();
    }

    // For Channel in Manual mode: never auto-sync
    if (this.syncMode === SyncMode.Manual) {
      return false;
    }

    // For Channel in Realtime or Polling mode: heartbeat at the
    // attachment's own interval (falls back to client-level value if zero).
    const interval =
      this.pollInterval > 0 ? this.pollInterval : heartbeatInterval;
    return Date.now() - this.lastHeartbeatTime >= interval;
  }

  /**
   * `updateHeartbeatTime` updates the last heartbeat time.
   */
  public updateHeartbeatTime(): void {
    this.lastHeartbeatTime = Date.now();
  }

  /**
   * `runWatchLoop` runs the watch loop.
   */
  public async runWatchLoop(
    watchStreamCreator: WatchStreamCreator,
  ): Promise<void> {
    const doLoop = async (): Promise<void> => {
      if (this.cancelled || this.watchStream || this.watchAbortController) {
        return;
      }
      if (this.watchLoopTimerID) {
        clearTimeout(this.watchLoopTimerID);
        this.watchLoopTimerID = undefined;
      }

      // Own cancellation before the first response, not only after init.
      const ac = new AbortController();
      this.watchAbortController = ac;
      try {
        const [stream] = await watchStreamCreator((err) => {
          // A cancelled stream must not clear or reconnect its successor.
          if (this.watchAbortController !== ac) {
            return;
          }
          this.watchStream = undefined;
          this.watchAbortController = undefined;
          if (!this.cancelled) {
            this.watchLoopTimerID = setTimeout(
              doLoop,
              this.reconnectStreamDelay(err),
            );
          }
        }, ac);
        if (this.watchAbortController === ac && !ac.signal.aborted) {
          this.watchStream = stream;
        }
      } catch {
        if (this.watchAbortController === ac) {
          this.watchAbortController = undefined;
        }
      }
    };

    await doLoop();
  }

  /**
   * `markDetaching` marks this attachment as being in the process of detaching.
   * Once marked, the sync loop will skip this attachment.
   */
  public markDetaching(): void {
    this._detaching = true;
  }

  /**
   * `isDetaching` returns whether this attachment is being detached.
   */
  public isDetaching(): boolean {
    return this._detaching;
  }

  /**
   * `resetDetaching` resets the detaching flag so the attachment can resume
   * syncing. Used when a detach RPC fails and the document remains attached.
   */
  public resetDetaching(): void {
    this._detaching = false;
  }

  /**
   * `markWriteRejected` marks this attachment as holding changes the server
   * refused to store (`ErrDocumentSizeExceedsLimit`, `ErrChangeTooLarge`).
   * The sync loop then skips this attachment alone, instead of the rejection
   * taking down the loop shared by every other attachment of the client.
   * Documents only.
   */
  public markWriteRejected(): void {
    this._writeRejected = true;
  }

  /**
   * `isWriteRejected` returns whether the sync loop should skip this
   * attachment because the server rejected its last push outright.
   */
  public isWriteRejected(): boolean {
    return this._writeRejected;
  }

  /**
   * `clearWriteRejected` lets the sync loop pick this attachment up again,
   * once a push has been accepted — an explicit `client.sync(doc)` after the
   * document was shrunk is the way back in.
   */
  public clearWriteRejected(): void {
    this._writeRejected = false;
  }

  /**
   * `markPushRefused` records that the server refused this attachment's last
   * push outright (`ErrDocumentSizeExceedsLimit`, `ErrChangeTooLarge`), on
   * whichever path pushed it: the sync loop, an explicit `client.sync(doc)`,
   * or a Manual-mode document. A keepalive deactivate reads it to leave the
   * document out of its detaches, which the server would refuse the same way.
   *
   * It is kept apart from `markWriteRejected` on purpose. That one parks the
   * attachment in the sync loop, and only the loop sets it; this one parks
   * nothing, so a push refused off the loop does not change what the loop
   * does with the document afterwards.
   */
  public markPushRefused(): void {
    this._pushRefused = true;
  }

  /**
   * `isPushRefused` returns whether the server refused this attachment's
   * last push outright, on any sync path.
   */
  public isPushRefused(): boolean {
    return this._pushRefused;
  }

  /**
   * `clearPushRefused` forgets the refusal once a push has been accepted.
   */
  public clearPushRefused(): void {
    this._pushRefused = false;
  }

  /**
   * `setSyncPromise` sets the in-progress sync promise for this attachment.
   */
  public setSyncPromise(promise: Promise<void>): void {
    this.syncPromise = promise;
  }

  /**
   * `clearSyncPromise` clears the in-progress sync promise.
   */
  public clearSyncPromise(): void {
    this.syncPromise = undefined;
  }

  /**
   * `waitForSyncComplete` waits for any in-progress sync to complete.
   */
  public async waitForSyncComplete(): Promise<void> {
    if (this.syncPromise) {
      try {
        await this.syncPromise;
      } catch {
        // Ignore sync errors — we just need it to finish
      }
    }
  }

  /**
   * `resetCancelled` clears the cancelled flag so the watch loop can run again
   * after a previous cancellation (e.g., after changeSyncMode back to Realtime).
   * Caller must invoke `runWatchLoop` immediately after to claim the stream slot;
   * `doLoop`'s controller ownership guard prevents double-stream creation if a
   * delayed `onDisconnect` callback from the previously-cancelled stream races.
   */
  public resetCancelled(): void {
    this.cancelled = false;
  }

  /**
   * `cancelWatchStream` cancels the watch stream.
   */
  public cancelWatchStream(): void {
    this.cancelled = true;

    const ac = this.watchAbortController;
    this.watchStream = undefined;
    this.watchAbortController = undefined;
    ac?.abort();
    clearTimeout(this.watchLoopTimerID);
    this.watchLoopTimerID = undefined;
  }
}
