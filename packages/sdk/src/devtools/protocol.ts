/*
 * Copyright 2024 The Yorkie Authors. All rights reserved.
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

import { DocEventsForReplay, DocNotification } from './types';

/**
 * `EventSourceDevPanel` is the name of the source representing messages
 *  from the Devtools panel.
 */
export const EventSourceDevPanel = 'yorkie-devtools-panel';

/**
 * `EventSourceSDK` is the name of the source representing messages
 * from the SDK.
 */
export const EventSourceSDK = 'yorkie-devtools-sdk';

/**
 * PanelToSDKMessage is a message sent from the Devtools panel to the SDK.
 */
export type PanelToSDKMessage =
  /**
   * Informs the SDK that the panel is available.
   */
  | { msg: 'devtools::connect' }

  /**
   * Informs the SDK that the panel is not available.
   */
  | { msg: 'devtools::disconnect' }

  /**
   * Informs the SDK that the panel is interested in receiving the "event" for the document,
   * starting with the initial "full sync" event.
   */
  | {
      msg: 'devtools::subscribe';
      docKey: string;
    };

/**
 * Definition of all messages the SDK can send to the Devtools panel.
 */
export type SDKToPanelMessage =
  /**
   * Sent when the dev panel is already opened and listened,
   * before the sdk is loaded. If the panel receives this message,
   * it will replay its initial "connect" message.
   */
  | {
      msg: 'refresh-devtools';
    }
  /**
   * Sent when the document is available for the panel to watch.
   */
  | {
      msg: 'doc::available';
      docKey: string;
      /**
       * The version of the SDK on the page. It is optional so that a panel
       * can tell an SDK that predates it from one that sends it.
       */
      sdkVersion?: string;
    }
  /**
   * Sent when a document the panel may be watching leaves the page: it
   * detached, or it was removed. The recording is kept, so the same key can
   * come back with `doc::available` when the document attaches again.
   */
  | {
      msg: 'doc::unavailable';
      docKey: string;
    }
  /**
   * Sent initially, to synchronize the entire current state of the document.
   */
  | {
      msg: 'doc::sync::full';
      docKey: string;
      events: Array<DocEventsForReplay>;
    }
  /**
   * Sent whenever the document is changed.
   */
  | {
      msg: 'doc::sync::partial';
      docKey: string;
      event: DocEventsForReplay;
    }
  /**
   * Sent initially, to hand over the notifications recorded so far. These are
   * the events that cannot be replayed, so they travel beside the replay
   * stream instead of inside it.
   */
  | {
      msg: 'doc::notification::full';
      docKey: string;
      notifications: Array<DocNotification>;
    }
  /**
   * Sent whenever the document's checkpoint moves, and after every full sync,
   * so the panel can tell which recorded local changes the server has taken.
   *
   * NOTE(hackerwins): This message is optional on both sides, so it needs no
   * protocol version. A panel that predates it ignores a message it does not
   * know, and an SDK that predates it never sends one, which the panel shows
   * as "sync state unknown".
   */
  | {
      msg: 'doc::checkpoint';
      docKey: string;
      /** The last `clientSeq` of this client the server has acknowledged. */
      clientSeq: number;
      /** The last `serverSeq` this client has received, as a decimal string. */
      serverSeq: string;
      /**
       * The index of the first recorded batch whose local changes count from
       * the same `clientSeq` counter as this checkpoint. Batches before it
       * were recorded before the counter was rewound (a re-anchor or a
       * restore), so their `clientSeq` cannot be compared with this one.
       */
      since: number;
    }
  /**
   * Sent whenever an event that cannot be replayed occurs in the document.
   */
  | {
      msg: 'doc::notification::partial';
      docKey: string;
      notification: DocNotification;
    };

export type FullPanelToSDKMessage = PanelToSDKMessage & {
  source: 'yorkie-devtools-panel';
};

export type FullSDKToPanelMessage = SDKToPanelMessage & {
  source: 'yorkie-devtools-sdk';
};
