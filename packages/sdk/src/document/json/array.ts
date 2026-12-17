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

import { logger, LogLevel } from '@yorkie-js/sdk/src/util/logger';
import { TimeTicket } from '@yorkie-js/sdk/src/document/time/ticket';
import { AddOperation } from '@yorkie-js/sdk/src/document/operation/add_operation';
import { ArraySetOperation } from '@yorkie-js/sdk/src/document/operation/array_set_operation';
import { MoveOperation } from '@yorkie-js/sdk/src/document/operation/move_operation';
import { RemoveOperation } from '@yorkie-js/sdk/src/document/operation/remove_operation';
import { ChangeContext } from '@yorkie-js/sdk/src/document/change/context';
import { CRDTElement } from '@yorkie-js/sdk/src/document/crdt/element';
import { CRDTArray } from '@yorkie-js/sdk/src/document/crdt/array';
import { Primitive } from '@yorkie-js/sdk/src/document/crdt/primitive';
import {
  JSONElement,
  WrappedElement,
  toWrappedElement,
  toJSONElement,
  buildCRDTElement,
} from '@yorkie-js/sdk/src/document/json/element';
import * as Devtools from '@yorkie-js/sdk/src/devtools/types';
import { Code, YorkieError } from '../../util/error';

/**
 * `JSONArray` represents JSON array, but unlike regular JSON, it has time
 * tickets created by a logical clock to resolve conflicts.
 */
export type JSONArray<T> = {
  /**
   * `getID` returns the ID, `TimeTicket` of this Object.
   */
  getID(): TimeTicket;

  /**
   * `getElementByID` returns the element for the given ID.
   */
  getElementByID(createdAt: TimeTicket): WrappedElement<T>;

  /**
   * `getElementByIndex` returns the element for the given index.
   */
  getElementByIndex(index: number): WrappedElement<T>;

  /**
   * `getLast` returns the last element of this array.
   */
  getLast(): WrappedElement<T>;

  /**
   * `setValue` sets the given value at the given index.
   */
  setValue(index: number, value: unknown): WrappedElement<T>;

  /**
   * `delete` deletes the element of the given index.
   */
  delete(index: number): WrappedElement<T>;

  /**
   * `deleteByID` deletes the element of the given ID.
   */
  deleteByID(createdAt: TimeTicket): WrappedElement<T>;

  /**
   * `insertBefore` inserts a value before the given next element.
   */
  insertBefore(nextID: TimeTicket, value: any): WrappedElement<T>;

  /**
   * `insertAfter` inserts a value after the given previous element.
   */
  insertAfter(prevID: TimeTicket, value: any): WrappedElement<T>;

  /**
   * `insertIntegerAfter` inserts a value after the given index.
   */
  insertIntegerAfter(index: number, value: number): WrappedElement<T>;

  /**
   * `moveBefore` moves the element before the given next element.
   */
  moveBefore(nextID: TimeTicket, id: TimeTicket): void;

  /**
   * `moveAfter` moves the element after the given previous element.
   */
  moveAfter(prevID: TimeTicket, id: TimeTicket): void;

  /**
   * `moveAfterByIndex` moves the element after the given index.
   */
  moveAfterByIndex(prevIndex: number, targetIndex: number): void;

  /**
   * `moveFront` moves the element before the first element.
   */
  moveFront(id: TimeTicket): void;

  /**
   * `moveLast` moves the element after the last element.
   */
  moveLast(id: TimeTicket): void;

  /**
   * `elements` returns an iterator of wrapped elements including CRDT metadata.
   */
  elements(): IterableIterator<WrappedElement<T>>;

  /**
   * `toTestString` returns a String containing the meta data of the node
   * for debugging purpose.
   */
  toTestString(): string;

  /**
   * `toJSForTest` returns the JSON object of this array for debugging.
   */
  toJSForTest(): Devtools.JSONElement;
} & Array<T>;

/**
 * `createJSONArray` creates a new instance of JSONArray.
 */
export function createJSONArray(
  context: ChangeContext,
  target: CRDTArray,
): JSONArray<WrappedElement> {
  const arrayProxy = new ArrayProxy(context, target);
  return new Proxy(target, arrayProxy.getHandlers()) as any;
}

/**
 * `isNumericString` checks if value is numeric string.
 */
function isNumericString(val: any): boolean {
  if (typeof val === 'string' || val instanceof String) {
    return !isNaN(val as any);
  }
  return false;
}

/**
 * `isReadOnlyArrayMethod` checks if the method is a standard array read-only operation.
 */
function isReadOnlyArrayMethod(method: string): boolean {
  return [
    'concat',
    'entries',
    'every',
    'filter',
    'find',
    'findIndex',
    'forEach',
    'join',
    'keys',
    'map',
    'reduce',
    'reduceRight',
    'slice',
    'some',
    'toLocaleString',
    'toString',
    'values',
  ].includes(method);
}

/**
 * `ArrayProxy` is a proxy for Array.
 */
export class ArrayProxy {
  private context: ChangeContext;
  private handlers: any;
  private array: CRDTArray;

  constructor(context: ChangeContext, array: CRDTArray) {
    this.context = context;
    this.array = array;
    this.handlers = {
      get: (
        target: CRDTArray,
        method: keyof JSONArray<unknown>,
        receiver: any,
      ): any => {
        if (method === 'getID') {
          return (): TimeTicket => {
            return target.getCreatedAt();
          };
        } else if (method === 'getElementByID') {
          return (createdAt: TimeTicket): WrappedElement | undefined => {
            const elem = target.getByID(createdAt);
            if (!elem || elem.isRemoved()) {
              return;
            }
            return toWrappedElement(context, elem);
          };
        } else if (method === 'getElementByIndex') {
          return (index: number): WrappedElement | undefined => {
            const elem = target.get(index);
            return toWrappedElement(context, elem);
          };
        } else if (method === 'getLast') {
          return (): WrappedElement | undefined => {
            return toWrappedElement(context, target.getLast());
          };
        } else if (method === 'delete') {
          return (index: number): WrappedElement | undefined => {
            const deleted = ArrayProxy.deleteInternalByIndex(
              context,
              target,
              index,
            );
            return toWrappedElement(context, deleted);
          };
        } else if (method === 'deleteByID') {
          return (createdAt: TimeTicket): WrappedElement | undefined => {
            const deleted = ArrayProxy.deleteInternalByID(
              context,
              target,
              createdAt,
            );
            return toWrappedElement(context, deleted);
          };
        } else if (method === 'insertAfter') {
          return (
            prevID: TimeTicket,
            value: any,
          ): WrappedElement | undefined => {
            const inserted = ArrayProxy.insertAfterInternal(
              context,
              target,
              ArrayProxy.resolvePrevAnchor(target, prevID),
              value,
            );
            return toWrappedElement(context, inserted);
          };
        } else if (method === 'insertIntegerAfter') {
          return (index: number, value: number): WrappedElement | undefined => {
            const array = ArrayProxy.insertIntegerAfterInternal(
              context,
              target,
              index,
              value,
            );
            return toWrappedElement(context, array);
          };
        } else if (method === 'insertBefore') {
          return (
            nextID: TimeTicket,
            value: any,
          ): WrappedElement | undefined => {
            const inserted = ArrayProxy.insertBeforeInternal(
              context,
              target,
              nextID,
              value,
            );
            return toWrappedElement(context, inserted);
          };
        } else if (method === 'setValue') {
          return (index: number, value: number): WrappedElement | undefined => {
            const array = ArrayProxy.setValueInternal(
              context,
              target,
              index,
              value,
            );
            return toWrappedElement(context, array);
          };
        } else if (method === 'moveBefore') {
          return (nextID: TimeTicket, id: TimeTicket): void => {
            ArrayProxy.moveBeforeInternal(context, target, nextID, id);
          };
          // JavaScript Native API
        } else if (method === 'moveAfter') {
          return (prevID: TimeTicket, id: TimeTicket): void => {
            ArrayProxy.moveAfterInternal(context, target, prevID, id);
          };
        } else if (method === 'moveAfterByIndex') {
          return (prevIndex: number, targetIndex: number): void => {
            ArrayProxy.moveAfterByIndexInternal(
              context,
              target,
              prevIndex,
              targetIndex,
            );
          };
        } else if (method === 'moveFront') {
          return (id: TimeTicket): void => {
            ArrayProxy.moveFrontInternal(context, target, id);
          };
        } else if (method === 'moveLast') {
          return (id: TimeTicket): void => {
            ArrayProxy.moveLastInternal(context, target, id);
          };
        } else if (isNumericString(method)) {
          return toJSONElement(context, target.get(Number(method as string)));
        } else if (method === 'push') {
          return (value: any): number => {
            return ArrayProxy.pushInternal(context, target, value);
          };
        } else if (method === 'splice') {
          return (
            start: number,
            deleteCount?: number,
            ...items: Array<any>
          ): JSONArray<JSONElement> => {
            return ArrayProxy.splice(
              context,
              target,
              start,
              deleteCount,
              ...items,
            );
          };
        } else if (method === 'length') {
          return target.length;
        } else if (typeof method === 'symbol' && method === Symbol.iterator) {
          return ArrayProxy.iteratorInternal.bind(this, context, target);
        } else if (method === 'elements') {
          return ArrayProxy.wrappedIteratorInternal.bind(this, context, target);
        } else if (method === 'includes') {
          return (searchElement: JSONElement, fromIndex?: number): boolean => {
            return ArrayProxy.includes(
              context,
              target,
              searchElement,
              fromIndex,
            );
          };
        } else if (method === 'indexOf') {
          return (searchElement: JSONElement, fromIndex?: number): number => {
            return ArrayProxy.indexOf(
              context,
              target,
              searchElement,
              fromIndex,
            );
          };
        } else if (method === 'lastIndexOf') {
          return (searchElement: JSONElement, fromIndex?: number): number => {
            return ArrayProxy.lastIndexOf(
              context,
              target,
              searchElement,
              fromIndex,
            );
          };
        } else if (method === 'toJSForTest') {
          return (): Devtools.JSONElement => {
            return target.toJSForTest();
          };
        } else if (method === 'toTestString') {
          return (): string => ArrayProxy.toTestString(target);
        } else if (
          typeof method === 'string' &&
          isReadOnlyArrayMethod(method)
        ) {
          return (...args: any) => {
            const arr = Array.from(target).map((elem) =>
              toJSONElement(context, elem),
            );
            return Array.prototype[method as any].apply(arr, args);
          };
        }

        // TODO we need to distinguish between the case we need to call default
        // behavior and the case where we need to call an internal method
        // throw new TypeError(`Unsupported method: ${String(method)}`);
        return Reflect.get(target, method, receiver);
      },

      set: (target: CRDTArray, key: string, value: any): boolean => {
        if (isNumericString(key)) {
          const index = Number(key);
          ArrayProxy.setValueInternal(context, target, index, value);
          return true;
        }
        return Reflect.set(target, key, value);
      },

      deleteProperty: (target: CRDTArray, key: string): boolean => {
        if (logger.isEnabled(LogLevel.Trivial)) {
          logger.trivial(`array[${key}]`);
        }
        ArrayProxy.deleteInternalByIndex(context, target, Number.parseInt(key));
        return true;
      },
    };
  }

  // eslint-disable-next-line jsdoc/require-jsdoc
  public static *iteratorInternal(
    change: ChangeContext,
    target: CRDTArray,
  ): IterableIterator<JSONElement> {
    for (const elem of target) {
      yield toJSONElement(change, elem)!;
    }
  }

  // eslint-disable-next-line jsdoc/require-jsdoc
  public static *wrappedIteratorInternal(
    change: ChangeContext,
    target: CRDTArray,
  ): IterableIterator<WrappedElement> {
    for (const elem of target) {
      yield toWrappedElement(change, elem)!;
    }
  }

  /**
   * `buildArrayElements` constructs array elements based on the user-provided array.
   */
  public static buildArrayElements(
    context: ChangeContext,
    value: Array<unknown>,
  ): Array<CRDTElement> {
    const elements: Array<CRDTElement> = [];
    for (const v of value) {
      const createdAt = context.issueTimeTicket();
      const elem = buildCRDTElement(context, v, createdAt);
      elements.push(elem);
    }
    return elements;
  }

  /**
   * `pushInternal` pushes the value to the target array. It appends after the
   * last LIVE slot rather than the last node. A removed tail is a slot this
   * replica has seen dead, and a peer whose vector covers the removal may
   * already have collected it, so anchoring on it made the append
   * unresolvable there (yorkie#2443).
   */
  public static pushInternal(
    context: ChangeContext,
    target: CRDTArray,
    value: unknown,
  ): number {
    ArrayProxy.insertAfterInternal(
      context,
      target,
      target.getLastLiveCreatedAt(),
      value,
    );
    return target.length;
  }

  /**
   * `isRemovedTarget` reports whether the target array holds the element of
   * the given creation time as removed. An element it does not hold at all is
   * left to the lookup that follows, which reports it as before.
   */
  private static isRemovedTarget(
    target: CRDTArray,
    createdAt: TimeTicket,
  ): boolean {
    const elem = target.getRGATreeList().getByID(createdAt)?.getElement();
    return !!elem && elem.isRemoved();
  }

  /**
   * `resolvePrevAnchor` returns the position identity to anchor on for an
   * insert or a move after the element of the given creation time. A removed
   * element is a slot this replica has seen dead, and a peer may already have
   * collected it, so the anchor re-resolves to the nearest live element
   * before it (or the head), as `moveBefore` resolves a removed `next`. See
   * "seen implies never referenced again" in Yorkie's
   * docs/design/garbage-collection.md.
   */
  private static resolvePrevAnchor(
    target: CRDTArray,
    prevCreatedAt: TimeTicket,
  ): TimeTicket {
    const prev = target.getRGATreeList().getByID(prevCreatedAt)?.getElement();
    if (prev && prev.isRemoved()) {
      return target.getPrevCreatedAt(prev.getCreatedAt());
    }

    // Convert element identity to position node identity. Fall back to
    // prevCreatedAt if not found in elementMap (e.g., getLastCreatedAt
    // returns a position identity directly).
    try {
      return target.posCreatedAt(prevCreatedAt);
    } catch {
      return prevCreatedAt;
    }
  }

  /**
   * `moveBeforeInternal` moves the given `createdAt` element
   * after the previously created element.
   *
   * The anchor is the nearest live element before next, so a next this
   * replica has seen removed still resolves. A target this replica has seen
   * removed is left where it is and nothing is produced: a peer may already
   * have collected it.
   */
  public static moveBeforeInternal(
    context: ChangeContext,
    target: CRDTArray,
    nextCreatedAt: TimeTicket,
    createdAt: TimeTicket,
  ): void {
    if (ArrayProxy.isRemovedTarget(target, createdAt)) {
      return;
    }
    const ticket = context.issueTimeTicket();
    const prevCreatedAt = target.getPrevCreatedAt(nextCreatedAt);
    const { deadNode, movedDiff } = target.moveAfter(
      prevCreatedAt,
      createdAt,
      ticket,
    );
    context.push(
      MoveOperation.create(
        target.getCreatedAt(),
        prevCreatedAt,
        createdAt,
        ticket,
      ),
    );
    // The `movedAt` stamp is part of the moved element's size; see
    // `CRDTRoot.accMovedElement` for why it cannot simply go to live.
    context.accMovedElement(target.getByID(createdAt)!, movedDiff);

    if (deadNode) {
      // A dead position node holds no element, so `getDataSize` never counted
      // it into live -- `gcOnlySize` is how a pair says "add to gc, take
      // nothing out of live". See `CRDTRoot.registerGCPair`.
      context.registerGCPair({
        parent: target.getRGATreeList(),
        child: deadNode,
        gcOnlySize: deadNode.getDataSize(),
      });
    }
  }

  /**
   * `moveAfterInternal` moves the given `createdAt` element
   * after the specific element. Converts element identity to
   * position identity for the prevCreatedAt, and a prev this replica has
   * seen removed to the nearest live element before it. A target this
   * replica has seen removed is left where it is, as in `moveBeforeInternal`.
   */
  public static moveAfterInternal(
    context: ChangeContext,
    target: CRDTArray,
    prevCreatedAt: TimeTicket,
    createdAt: TimeTicket,
  ): void {
    if (ArrayProxy.isRemovedTarget(target, createdAt)) {
      return;
    }
    const ticket = context.issueTimeTicket();
    const posCreatedAt = ArrayProxy.resolvePrevAnchor(target, prevCreatedAt);
    const { deadNode, movedDiff } = target.moveAfter(
      posCreatedAt,
      createdAt,
      ticket,
    );
    context.push(
      MoveOperation.create(
        target.getCreatedAt(),
        posCreatedAt,
        createdAt,
        ticket,
      ),
    );
    // The `movedAt` stamp is part of the moved element's size; see
    // `CRDTRoot.accMovedElement` for why it cannot simply go to live.
    context.accMovedElement(target.getByID(createdAt)!, movedDiff);

    if (deadNode) {
      // A dead position node holds no element, so `getDataSize` never counted
      // it into live -- `gcOnlySize` is how a pair says "add to gc, take
      // nothing out of live". See `CRDTRoot.registerGCPair`.
      context.registerGCPair({
        parent: target.getRGATreeList(),
        child: deadNode,
        gcOnlySize: deadNode.getDataSize(),
      });
    }
  }

  /**
   * `moveAfterByIndexInternal` moves the given element to its new
   * position after the given previous element.
   */
  public static moveAfterByIndexInternal(
    context: ChangeContext,
    target: CRDTArray,
    prevIndex: number,
    targetIndex: number,
  ): void {
    const prevElem = target.get(prevIndex);
    if (!prevElem) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `index out of bounds: ${prevIndex}`,
      );
    }

    const targetElem = target.get(targetIndex);
    if (!targetElem) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `index out of bounds: ${targetIndex}`,
      );
    }

    ArrayProxy.moveAfterInternal(
      context,
      target,
      prevElem.getCreatedAt(),
      targetElem.getCreatedAt(),
    );
  }

  /**
   * `moveFrontInternal` moves the given `createdAt` element
   * at the first of array. A target this replica has seen removed is left
   * where it is, as in `moveBeforeInternal`.
   */
  public static moveFrontInternal(
    context: ChangeContext,
    target: CRDTArray,
    createdAt: TimeTicket,
  ): void {
    if (ArrayProxy.isRemovedTarget(target, createdAt)) {
      return;
    }
    const ticket = context.issueTimeTicket();
    const head = target.getHead();
    const { deadNode, movedDiff } = target.moveAfter(
      head.getCreatedAt(),
      createdAt,
      ticket,
    );
    context.push(
      MoveOperation.create(
        target.getCreatedAt(),
        head.getCreatedAt(),
        createdAt,
        ticket,
      ),
    );
    // The `movedAt` stamp is part of the moved element's size; see
    // `CRDTRoot.accMovedElement` for why it cannot simply go to live.
    context.accMovedElement(target.getByID(createdAt)!, movedDiff);

    if (deadNode) {
      // A dead position node holds no element, so `getDataSize` never counted
      // it into live -- `gcOnlySize` is how a pair says "add to gc, take
      // nothing out of live". See `CRDTRoot.registerGCPair`.
      context.registerGCPair({
        parent: target.getRGATreeList(),
        child: deadNode,
        gcOnlySize: deadNode.getDataSize(),
      });
    }
  }

  /**
   * `moveLastInternal` moves the given `createdAt` element after the last
   * live slot, for the reason `pushInternal` appends there. A target this
   * replica has seen removed is left where it is, as in
   * `moveBeforeInternal`.
   */
  public static moveLastInternal(
    context: ChangeContext,
    target: CRDTArray,
    createdAt: TimeTicket,
  ): void {
    if (ArrayProxy.isRemovedTarget(target, createdAt)) {
      return;
    }
    const ticket = context.issueTimeTicket();
    const last = target.getLastLiveCreatedAt();
    const { deadNode, movedDiff } = target.moveAfter(last, createdAt, ticket);
    context.push(
      MoveOperation.create(target.getCreatedAt(), last, createdAt, ticket),
    );
    // The `movedAt` stamp is part of the moved element's size; see
    // `CRDTRoot.accMovedElement` for why it cannot simply go to live.
    context.accMovedElement(target.getByID(createdAt)!, movedDiff);

    if (deadNode) {
      // A dead position node holds no element, so `getDataSize` never counted
      // it into live -- `gcOnlySize` is how a pair says "add to gc, take
      // nothing out of live". See `CRDTRoot.registerGCPair`.
      context.registerGCPair({
        parent: target.getRGATreeList(),
        child: deadNode,
        gcOnlySize: deadNode.getDataSize(),
      });
    }
  }

  /**
   * `insertAfterInternal` inserts the value after the previously
   * created element.
   */
  public static insertAfterInternal(
    context: ChangeContext,
    target: CRDTArray,
    prevCreatedAt: TimeTicket,
    value: unknown,
  ): CRDTElement {
    const createdAt = context.issueTimeTicket();
    const element = buildCRDTElement(context, value, createdAt);
    target.insertAfter(prevCreatedAt, element);
    context.registerElement(element, target);
    context.push(
      AddOperation.create(
        target.getCreatedAt(),
        prevCreatedAt,
        element.deepcopy(),
        createdAt,
      ),
    );
    return element;
  }

  /**
   * `insertIntegerAfterInternal` inserts the given integer after the given previous element.
   */
  public static insertIntegerAfterInternal(
    context: ChangeContext,
    target: CRDTArray,
    index: number,
    value: number,
  ): CRDTElement {
    const prevElem = target.get(index);
    if (!prevElem) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `index out of bounds: ${index}`,
      );
    }

    // Convert element identity to position identity for the anchor.
    let posCreatedAt: TimeTicket;
    try {
      posCreatedAt = target.posCreatedAt(prevElem.getCreatedAt());
    } catch {
      posCreatedAt = prevElem.getCreatedAt();
    }
    ArrayProxy.insertAfterInternal(context, target, posCreatedAt, value);
    return target;
  }

  /**
   * `insertBeforeInternal` inserts the value before the previously created element.
   */
  public static insertBeforeInternal(
    context: ChangeContext,
    target: CRDTArray,
    nextCreatedAt: TimeTicket,
    value: unknown,
  ): CRDTElement {
    return ArrayProxy.insertAfterInternal(
      context,
      target,
      target.getPrevCreatedAt(nextCreatedAt),
      value,
    );
  }

  /**
   * `setValueInternal` sets the given value at the given index.
   */
  public static setValueInternal(
    context: ChangeContext,
    target: CRDTArray,
    index: number,
    value: unknown,
  ): CRDTElement {
    const prev = target.get(index);
    if (!prev) {
      throw new YorkieError(
        Code.ErrInvalidArgument,
        `index out of bounds: ${index}`,
      );
    }

    ArrayProxy.setByIndexInternal(context, target, prev.getCreatedAt(), value);
    return target;
  }

  /**
   * `setByIndexInternal` sets the element of the given index.
   */
  public static setByIndexInternal(
    context: ChangeContext,
    target: CRDTArray,
    createdAt: TimeTicket,
    value: unknown,
  ): CRDTElement {
    const ticket = context.issueTimeTicket();
    const element = buildCRDTElement(context, value, ticket);

    const copiedValue = element.deepcopy();

    const anchorAt = target.setAnchor(createdAt, ticket);
    const op = ArraySetOperation.create(
      target.getCreatedAt(),
      createdAt,
      copiedValue,
      ticket,
    );
    op.setAnchorAt(anchorAt);
    context.push(op);

    const removed = target.set(createdAt, anchorAt, element, ticket);
    context.registerElement(element, target);

    // NOTE(hackerwins): The displaced element has to be registered here too,
    // not only in `ArraySetOperation.execute`. This path runs against the
    // clone the updater is given, so leaving it out makes the clone's
    // accounting drift from the document the operation is replayed on.
    // `json/object.ts`'s `setInternal` registers the value it replaces the
    // same way.
    if (removed) {
      context.registerRemovedElement(removed);
    }

    return element;
  }

  /**
   * `deleteInternalByIndex` deletes target element of given index.
   */
  public static deleteInternalByIndex(
    context: ChangeContext,
    target: CRDTArray,
    index: number,
  ): CRDTElement | undefined {
    const ticket = context.issueTimeTicket();
    const deleted = target.deleteByIndex(index, ticket);
    if (!deleted) {
      return;
    }

    context.push(
      RemoveOperation.create(
        target.getCreatedAt(),
        deleted.getCreatedAt(),
        ticket,
      ),
    );
    context.registerRemovedElement(deleted);
    return deleted;
  }

  /**
   * `deleteInternalByID` deletes the element of the given ID. An element this
   * replica has seen removed is already gone, and a peer may have collected
   * it, so deleting it again produces nothing.
   */
  public static deleteInternalByID(
    context: ChangeContext,
    target: CRDTArray,
    createdAt: TimeTicket,
  ): CRDTElement {
    const held = target.getRGATreeList().getByID(createdAt)?.getElement();
    if (held && held.isRemoved()) {
      return held;
    }
    const ticket = context.issueTimeTicket();
    const deleted = target.delete(createdAt, ticket);
    context.push(
      RemoveOperation.create(
        target.getCreatedAt(),
        deleted.getCreatedAt(),
        ticket,
      ),
    );
    context.registerRemovedElement(deleted);
    return deleted;
  }

  /**
   * `splice` is a method to remove elements from the array.
   */
  public static splice(
    context: ChangeContext,
    target: CRDTArray,
    start: number,
    deleteCount?: number,
    ...items: Array<any>
  ): JSONArray<JSONElement> {
    const length = target.length;
    const from =
      start >= 0 ? Math.min(start, length) : Math.max(length + start, 0);
    const to =
      deleteCount === undefined
        ? length
        : deleteCount < 0
          ? from
          : Math.min(from + deleteCount, length);
    const removeds: JSONArray<JSONElement> = [] as any;
    for (let i = from; i < to; i++) {
      const removed = ArrayProxy.deleteInternalByIndex(context, target, from);
      if (removed) {
        const removedElem = removed.deepcopy();
        removedElem.setRemovedAt();
        removeds.push(toJSONElement(context, removedElem)!);
      }
    }
    if (items) {
      let previousID: TimeTicket;
      if (from === 0) {
        previousID = target.getHead().getID();
      } else {
        // Convert element identity to position identity for the anchor.
        const elemID = target.get(from - 1)!.getID();
        try {
          previousID = target.posCreatedAt(elemID);
        } catch {
          previousID = elemID;
        }
      }
      for (const item of items) {
        const newElem = ArrayProxy.insertAfterInternal(
          context,
          target,
          previousID,
          item,
        );
        previousID = newElem.getID();
      }
    }
    return removeds;
  }

  /**
   * `includes` returns true if the given element is in the array.
   */
  public static includes(
    context: ChangeContext,
    target: CRDTArray,
    searchElement: JSONElement,
    fromIndex?: number,
  ): boolean {
    const length = target.length;
    const from =
      fromIndex === undefined
        ? 0
        : fromIndex < 0
          ? Math.max(fromIndex + length, 0)
          : fromIndex;

    if (from >= length) return false;

    if (Primitive.isSupport(searchElement)) {
      const arr = Array.from(target).map((elem) =>
        toJSONElement(context, elem),
      );
      return arr.includes(searchElement, from);
    }

    for (let i = from; i < length; i++) {
      if (
        target.get(i)?.getID() === (searchElement as WrappedElement).getID()
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * `indexOf` returns the index of the given element.
   */
  public static indexOf(
    context: ChangeContext,
    target: CRDTArray,
    searchElement: JSONElement,
    fromIndex?: number,
  ): number {
    const length = target.length;
    const from =
      fromIndex === undefined
        ? 0
        : fromIndex < 0
          ? Math.max(fromIndex + length, 0)
          : fromIndex;

    if (from >= length) return -1;

    if (Primitive.isSupport(searchElement)) {
      const arr = Array.from(target).map((elem) =>
        toJSONElement(context, elem),
      );
      return arr.indexOf(searchElement, from);
    }

    for (let i = from; i < length; i++) {
      if (
        target.get(i)?.getID() === (searchElement as WrappedElement).getID()
      ) {
        return i;
      }
    }
    return -1;
  }

  /**
   * `lastIndexOf` returns the last index of the given element.
   */
  public static lastIndexOf(
    context: ChangeContext,
    target: CRDTArray,
    searchElement: JSONElement,
    fromIndex?: number,
  ): number {
    const length = target.length;
    const from =
      fromIndex === undefined || fromIndex >= length
        ? length - 1
        : fromIndex < 0
          ? fromIndex + length
          : fromIndex;

    if (from < 0) return -1;

    if (Primitive.isSupport(searchElement)) {
      const arr = Array.from(target).map((elem) =>
        toJSONElement(context, elem),
      );
      return arr.lastIndexOf(searchElement, from);
    }

    for (let i = from; i > 0; i--) {
      if (
        target.get(i)?.getID() === (searchElement as WrappedElement).getID()
      ) {
        return i;
      }
    }
    return -1;
  }
  /**
   * `toTestString` returns a String containing the meta data of the node
   * for debugging purpose.
   */
  public static toTestString(target: CRDTArray): string {
    return target.toTestString();
  }

  /**
   * `getHandlers` gets handlers.
   */
  public getHandlers(): any {
    return this.handlers;
  }
}
