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
  ActorID,
  InitialActorID,
} from '@yorkie-js/sdk/src/document/time/actor_id';
import {
  OpSource,
  Operation,
  OpInfo,
} from '@yorkie-js/sdk/src/document/operation/operation';
import { CRDTRoot } from '@yorkie-js/sdk/src/document/crdt/root';
import { ChangeID } from '@yorkie-js/sdk/src/document/change/change_id';
import { Indexable } from '@yorkie-js/sdk/src/document/document';
import { converter } from '@yorkie-js/sdk/src/api/converter';
import { HistoryOperation } from '@yorkie-js/sdk/src/document/history';
import {
  PresenceChange,
  PresenceChangeType,
} from '@yorkie-js/sdk/src/document/presence/change';
import { deepcopy } from '@yorkie-js/sdk/src/util/object';
import { ChangeApplyError } from '@yorkie-js/sdk/src/util/error';
import { ChangeEvent } from '@yorkie-js/sdk/src/document/change/change_event';

/**
 * `ChangeStruct` represents the structure of Change.
 * This is used to serialize and deserialize Change.
 */
export type ChangeStruct<P extends Indexable> = {
  changeID: string;
  message?: string;
  operations?: Array<string>;
  // A `Patch` serializes its local-only `full` copy alongside the changed
  // keys, so a pending patch restored from offline persistence can still be
  // rewritten into the put it stands for.
  presenceChange?: {
    type: PresenceChangeType;
    presence?: P | Partial<P>;
    full?: P;
  };
  // `undoRedo` marks a change an undo or a redo produced. It is serialized
  // because a queued change outlives this process -- the offline-persistence
  // layer writes it and replays it after a reload -- and a replay has to reuse
  // the source the change originally ran under. See `Change.isUndoRedo`.
  undoRedo?: boolean;
  // `events` are serialized so a queued change keeps them across a reload
  // and still hands them to the server when it is finally pushed.
  events?: Array<ChangeEvent>;
};

/**
 * `Change` represents a unit of modification in the document.
 */
export class Change<P extends Indexable> {
  private id: ChangeID;

  // `operations` represent a series of user edits.
  private operations: Array<Operation>;

  // `presenceChange` represents the presenceChange of the user who made the change.
  private presenceChange?: PresenceChange<P>;

  // `message` is used to save a description of the change.
  private message?: string;

  // `undoRedo` records that this change was produced by an undo or a redo, so
  // it ran with `OpSource.UndoRedo`. That source is the only thing
  // `SetOperation.execute`/`RemoveOperation.execute` consult to skip an
  // operation whose target now sits under a removed parent, so anything that
  // replays a queued change -- `Document.applySnapshot`, `reissueActor`, the
  // persisted-log replay -- has to execute it under that source again or it
  // runs an operation that never ran.
  private undoRedo: boolean;

  // `events` are app-defined notices the server delivers through the event
  // webhook once it stores this change. Only `Document.update` sets them: a
  // change an undo or a redo produces never carries any.
  private events: Array<ChangeEvent>;

  constructor({
    id,
    operations,
    presenceChange,
    message,
    undoRedo,
    events,
  }: {
    id: ChangeID;
    operations?: Array<Operation>;
    presenceChange?: PresenceChange<P>;
    message?: string;
    undoRedo?: boolean;
    events?: Array<ChangeEvent>;
  }) {
    this.id = id;
    this.operations = operations || [];
    this.presenceChange = presenceChange;
    this.message = message;
    this.undoRedo = undoRedo || false;
    this.events = events || [];
  }

  /**
   * `create` creates a new instance of Change.
   */
  public static create<P extends Indexable>({
    id,
    operations,
    presenceChange,
    message,
    undoRedo,
    events,
  }: {
    id: ChangeID;
    operations?: Array<Operation>;
    presenceChange?: PresenceChange<P>;
    message?: string;
    undoRedo?: boolean;
    events?: Array<ChangeEvent>;
  }): Change<P> {
    return new Change({
      id,
      operations,
      presenceChange,
      message,
      undoRedo,
      events,
    });
  }

  /**
   * `getID` returns the ID of this change.
   */
  public getID(): ChangeID {
    return this.id;
  }

  /**
   * `getMessage` returns the message of this change.
   */
  public getMessage(): string | undefined {
    return this.message;
  }

  /**
   * `getEvents` returns the app-defined events attached to this change.
   */
  public getEvents(): Array<ChangeEvent> {
    return this.events;
  }

  /**
   * `hasOperations` returns whether this change has operations or not.
   */
  public hasOperations(): boolean {
    return this.operations.length > 0;
  }

  /**
   * `getOperations` returns the operations of this change.
   */
  public getOperations(): Array<Operation> {
    return this.operations;
  }

  /**
   * `setActor` sets the given actor. An operation takes it only when it was
   * executed under the initial actor. One executed under a real actor keeps
   * its ticket: the tickets of two clients have already been compared with it,
   * and it is unique as it is.
   */
  public setActor(actorID: ActorID): void {
    for (const operation of this.operations) {
      if (operation.getExecutedAt().getActorID() === InitialActorID) {
        operation.setActor(actorID);
      }
    }

    this.id = this.id.setActor(actorID);
  }

  /**
   * `isUndoRedo` returns whether an undo or a redo produced this change, which
   * is to say whether a replay of it has to use `OpSource.UndoRedo`.
   */
  public isUndoRedo(): boolean {
    return this.undoRedo;
  }

  /**
   * `markAsUndoRedo` records that an undo or a redo produced this change.
   */
  public markAsUndoRedo(): void {
    this.undoRedo = true;
  }

  /**
   * `hasPresenceChange` returns whether this change has presence change or not.
   */
  public hasPresenceChange(): boolean {
    return this.presenceChange !== undefined;
  }

  /**
   * `getPresenceChange` returns the presence change of this change.
   */
  public getPresenceChange(): PresenceChange<P> | undefined {
    return this.presenceChange;
  }

  /**
   * `setPresenceChange` replaces the presence change of this change. It is how
   * a pending patch is rewritten into the full put the server asks for when it
   * has no base to fold the patch into. The presence it resolves to is the
   * same either way, so the change this document already applied locally
   * stands.
   */
  public setPresenceChange(presenceChange: PresenceChange<P>): void {
    this.presenceChange = presenceChange;
  }

  /**
   * `execute` executes the operations of this change to the given root.
   */
  public execute(
    root: CRDTRoot,
    presences: Map<ActorID, P>,
    source: OpSource,
  ): {
    operations: Array<Operation>;
    opInfos: Array<OpInfo>;
    reverseOps: Array<HistoryOperation<P>>;
  } {
    const changeOpInfos: Array<OpInfo> = [];
    const changeOperations: Array<Operation> = [];
    const reverseOps: Array<HistoryOperation<P>> = [];

    for (const [opIndex, operation] of this.operations.entries()) {
      let executionResult;
      try {
        executionResult = operation.execute(
          root,
          source,
          this.id.getVersionVector(),
          // Marked only once the undo or redo has run, so this is a replay of
          // a queued change, not the execution that issues it.
          this.undoRedo,
        );
      } catch (cause) {
        // NOTE: only a remote change is named. The wedged-document problem is
        // specific to the pull path — the checkpoint does not advance past a
        // change that throws, so the server redelivers it forever — while a
        // local `update` or an undo/redo reports the failure straight to the
        // caller that asked for it. Wrapping those would replace the error
        // code an operation deliberately threw (`ErrInvalidArgument`,
        // `ErrInvalidType`, ...) with `ErrChangeApplyFailed` for every
        // consumer of the public API.
        if (source !== OpSource.Remote) {
          throw cause;
        }

        // NOTE: the failing operation is only identifiable here. Name it now
        // so the document can report which operation of which change is
        // stuck; the document key is added as the error passes through
        // `Document`. The name is the operation's type and target element,
        // never `toTestString()`: that serializer embeds the operation's
        // payload, i.e. the plaintext document content, and this message
        // reaches application code and the console.
        throw new ChangeApplyError({
          changeID: this.id.toTestString(),
          opIndex,
          operation: `${
            operation.constructor.name
          } on ${operation.getParentCreatedAt().toTestString()}`,
          cause,
        });
      }
      // NOTE(hackerwins): If the element was removed while executing undo/redo,
      // the operation is not executed and executionResult is undefined.
      if (!executionResult) continue;
      const { opInfos, reverseOp, declined } = executionResult;
      if (declined) {
        if (reverseOp) {
          reverseOps.unshift(reverseOp);
        }
        continue;
      }
      changeOpInfos.push(...opInfos);
      changeOperations.push(operation);
      // TODO(hackerwins): This condition should be removed after implementing
      // all reverse operations.
      if (reverseOp) {
        reverseOps.unshift(reverseOp);
      }
    }

    if (this.presenceChange) {
      if (this.presenceChange.type === PresenceChangeType.Put) {
        presences.set(
          this.id.getActorID(),
          deepcopy(this.presenceChange.presence),
        );
      } else if (this.presenceChange.type === PresenceChangeType.Patch) {
        // A patch is an upload-side encoding: only the changed keys go on the
        // wire. A locally minted one carries the whole presence as of that
        // change in `full`, so there is nothing to fold -- apply that. One
        // decoded off the wire has no `full` (it never goes on the wire), so
        // fold its keys onto the presence already held for that actor, which
        // is what the server would have done before storing it.
        const actorID = this.id.getActorID();
        presences.set(
          actorID,
          this.presenceChange.full
            ? deepcopy(this.presenceChange.full)
            : ({
                ...(presences.get(actorID) ?? {}),
                ...deepcopy(this.presenceChange.presence),
              } as P),
        );
      } else {
        presences.delete(this.id.getActorID());
      }
    }

    return { operations: changeOperations, opInfos: changeOpInfos, reverseOps };
  }

  /**
   * `toTestString` returns a string containing the meta data of this change.
   */
  public toTestString(): string {
    return `${this.operations
      .map((operation) => operation.toTestString())
      .join(',')}`;
  }

  /**
   * `toStruct` returns the structure of this change.
   */
  public toStruct(): ChangeStruct<P> {
    return {
      changeID: converter.bytesToHex(converter.changeIDToBinary(this.getID())),
      message: this.getMessage(),
      operations: this.getOperations().map((op) =>
        converter.bytesToHex(converter.operationToBinary(op)),
      ),
      presenceChange: this.getPresenceChange(),
      // Written only when set, so a change no undo produced serializes exactly
      // as it did before this field existed.
      undoRedo: this.undoRedo || undefined,
      // Written only when present, like `undoRedo`.
      events: this.events.length ? this.events : undefined,
    };
  }

  /**
   * `fromStruct` creates a instance of Change from the struct.
   */
  public static fromStruct<P extends Indexable>(
    struct: ChangeStruct<P>,
  ): Change<P> {
    const { changeID, operations, presenceChange, message, undoRedo, events } =
      struct;
    return Change.create<P>({
      id: converter.bytesToChangeID(converter.hexToBytes(changeID)),
      operations: operations?.map((op) => {
        return converter.bytesToOperation(converter.hexToBytes(op));
      }),
      presenceChange: presenceChange as any,
      message,
      undoRedo,
      events,
    });
  }
}
