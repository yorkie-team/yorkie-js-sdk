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

import {
  Client,
  ClientStatus,
  ClientCondition,
  SyncMode,
} from '@yorkie-js/sdk/src/client/client';
import { MemoryDocStore } from '@yorkie-js/sdk/src/client/doc-store';
import { WebLocksSessionLock } from '@yorkie-js/sdk/src/client/session-lock';
import {
  Document,
  DocEventType,
  StreamConnectionStatus,
  DocSyncStatus,
  DocStatus,
} from '@yorkie-js/sdk/src/document/document';
import { Channel as Presence } from '@yorkie-js/sdk/src/document/presence/presence';
import { Text } from '@yorkie-js/sdk/src/document/json/text';
import { Tree } from '@yorkie-js/sdk/src/document/json/tree';
import {
  Counter,
  DedupCounter,
} from '@yorkie-js/sdk/src/document/json/counter';
import { CounterType } from '@yorkie-js/sdk/src/document/crdt/counter';
import { TimeTicket } from '@yorkie-js/sdk/src/document/time/ticket';
import { VersionVector } from '@yorkie-js/sdk/src/document/time/version_vector';
import { OpSource } from '@yorkie-js/sdk/src/document/operation/operation';
import { Change } from '@yorkie-js/sdk/src/document/change/change';
import {
  Code,
  YorkieError,
  ChangeApplyError,
} from '@yorkie-js/sdk/src/util/error';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { isRetryableError } from '@yorkie-js/sdk/src/client/retryable';
import * as Devtools from '@yorkie-js/sdk/src/devtools/types';
import {
  EventSourceDevPanel,
  EventSourceSDK,
} from '@yorkie-js/sdk/src/devtools/protocol';
import { teardownDevtools } from '@yorkie-js/sdk/src/devtools';
import {
  Channel,
  ChannelStatus,
  ChannelEventType,
} from '@yorkie-js/sdk/src/channel/channel';
import * as YSON from '@yorkie-js/sdk/src/document/yson';

export {
  Client,
  ClientStatus,
  ClientCondition,
  SyncMode,
  type ClientOptions,
  type AttachOptions,
  type AttachChannelOptions,
  type ResyncOptions,
} from '@yorkie-js/sdk/src/client/client';
export {
  type DocStore,
  type StoredChange,
  type StoredDoc,
  MemoryDocStore,
} from '@yorkie-js/sdk/src/client/doc-store';
export {
  type SessionLock,
  type SessionLockHandle,
  WebLocksSessionLock,
} from '@yorkie-js/sdk/src/client/session-lock';
export { type RevisionSummary } from '@yorkie-js/sdk/src/api/revision';
export {
  Channel,
  ChannelStatus,
  ChannelEventType,
  type ChannelEvent,
} from '@yorkie-js/sdk/src/channel/channel';
export {
  DocEventType,
  type SnapshotEvent,
  type LocalChangeEvent,
  type RemoteChangeEvent,
  type ConnectionChangedEvent,
  type SyncStatusChangedEvent,
  type WatchedEvent,
  type UnwatchedEvent,
  type PresenceChangedEvent,
  type InitializedEvent,
  StreamConnectionStatus,
  DocSyncStatus,
  DocStatus,
  type Indexable,
  type Json,
  type DocEvent,
  type DocEvents,
  type EpochMismatchEvent,
  type WriteRejectedEvent,
  Document,
  type ChangeInfo,
} from '@yorkie-js/sdk/src/document/document';
export {
  type UpdateOptions,
  type ChangeEventInput,
  type ChangeEvent,
} from '@yorkie-js/sdk/src/document/change/change_event';
export { Channel as Presence } from '@yorkie-js/sdk/src/document/presence/presence';
export {
  type Observer,
  type Observable,
  type NextFn,
  type ErrorFn,
  type CompleteFn,
  type Unsubscribe,
} from '@yorkie-js/sdk/src/util/observable';
export {
  TimeTicket,
  type TimeTicketStruct,
} from '@yorkie-js/sdk/src/document/time/ticket';
export { type ActorID } from '@yorkie-js/sdk/src/document/time/actor_id';
export { VersionVector } from '@yorkie-js/sdk/src/document/time/version_vector';
export type {
  OpInfo,
  CounterOpInfo,
  IncreaseOpInfo,
  ObjectOpInfo,
  SetOpInfo,
  RemoveOpInfo,
  ArrayOpInfo,
  AddOpInfo,
  MoveOpInfo,
  TextOpInfo,
  EditOpInfo,
  StyleOpInfo,
  TreeOpInfo,
  TreeEditOpInfo,
  TreeStyleOpInfo,
} from '@yorkie-js/sdk/src/document/operation/operation';
export { OpSource } from '@yorkie-js/sdk/src/document/operation/operation';

export {
  Primitive,
  type PrimitiveValue,
} from '@yorkie-js/sdk/src/document/crdt/primitive';
import { Primitive } from '@yorkie-js/sdk/src/document/crdt/primitive';

export {
  type WrappedElement,
  type JSONElement,
} from '@yorkie-js/sdk/src/document/json/element';
export { type JSONObject } from '@yorkie-js/sdk/src/document/json/object';
export { type JSONArray } from '@yorkie-js/sdk/src/document/json/array';
export {
  Counter,
  DedupCounter,
} from '@yorkie-js/sdk/src/document/json/counter';
export {
  CounterType,
  type CounterValue,
} from '@yorkie-js/sdk/src/document/crdt/counter';
export {
  Text,
  type TextPosStruct,
  type TextPosStructRange,
} from '@yorkie-js/sdk/src/document/json/text';
export {
  Tree,
  type TreeNode,
  type ElementNode,
  type TextNode,
  type TreeChange,
  type TreeChangeType,
  type CRDTTreeNodeIDStruct,
  type TreePosStructRange,
} from '@yorkie-js/sdk/src/document/json/tree';
export { Change } from '@yorkie-js/sdk/src/document/change/change';
export {
  Code,
  YorkieError,
  ChangeApplyError,
} from '@yorkie-js/sdk/src/util/error';
export { converter } from '@yorkie-js/sdk/src/api/converter';
export { isRetryableError } from '@yorkie-js/sdk/src/client/retryable';

import { LogLevel, setLogLevel } from '@yorkie-js/sdk/src/util/logger';
export { LogLevel, setLogLevel } from '@yorkie-js/sdk/src/util/logger';

export {
  EventSourceDevPanel,
  EventSourceSDK,
  type PanelToSDKMessage,
  type SDKToPanelMessage,
  type FullPanelToSDKMessage,
  type FullSDKToPanelMessage,
} from '@yorkie-js/sdk/src/devtools/protocol';
export { teardownDevtools } from '@yorkie-js/sdk/src/devtools';
export { Devtools };
export { YSON };

/**
 * The top-level yorkie namespace with additional properties.
 *
 * In production, this will be called exactly once and the result
 * assigned to the `yorkie` global.
 *
 * e.g) `new yorkie.Client(...);`
 *
 * It carries every runtime export this module exposes by name, so a default
 * import and a namespace import agree. Before the `exports` map, the UMD was
 * the only published entry and Node, esbuild and webpack handed out the whole
 * `module.exports` as the default; keep that surface. A new runtime export
 * belongs here too, and `test/unit/yorkie_test.ts` fails until it is added.
 */
export default {
  Client,
  ClientStatus,
  ClientCondition,
  SyncMode,
  MemoryDocStore,
  WebLocksSessionLock,
  Channel,
  ChannelStatus,
  ChannelEventType,
  Document,
  DocEventType,
  StreamConnectionStatus,
  DocSyncStatus,
  DocStatus,
  Presence,
  TimeTicket,
  VersionVector,
  OpSource,
  Primitive,
  Counter,
  DedupCounter,
  CounterType,
  Text,
  Tree,
  Change,
  Code,
  YorkieError,
  ChangeApplyError,
  converter,
  isRetryableError,
  LogLevel,
  setLogLevel,
  EventSourceDevPanel,
  EventSourceSDK,
  teardownDevtools,
  Devtools,
  YSON,
};

// TODO(hackerwins): Remove this when we have a better way to expose the API.
if (typeof globalThis !== 'undefined') {
  (globalThis as any).yorkie = {
    Client,
    Document,
    MemoryDocStore,
    Primitive,
    Text,
    Counter,
    DedupCounter,
    Tree,
    Channel,
    ChannelEventType,
    YSON,
    LogLevel,
    setLogLevel,
  };
}
