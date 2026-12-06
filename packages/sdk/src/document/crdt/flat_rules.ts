/*
 * Copyright 2026 The Yorkie Authors. All rights reserved.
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

/**
 * The view schema of a FlatTree comes from tree node rules, the format of a
 * project schema's yorkie.Tree rules (`TreeNodeRule`) with two more fields
 * for the view: `tableRole` and `scoped`. `newFlatSchema` derives the
 * `FlatSchema` the view is corrected with. It mirrors yorkie's
 * pkg/document/crdt/flat_rules.go: keep the two in step with the vectors in
 * test/unit/document/crdt/testdata/flat_rules.json.
 */
import type { TreeNodeRule } from '@yorkie-js/schema/src/rulesets';
import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';
import { DataSize } from '@yorkie-js/sdk/src/util/resource';
import {
  contentExprFirst,
  contentExprNames,
  contentExprNullable,
  parseContentExpression,
} from '@yorkie-js/sdk/src/document/schema/content-expression';
import { buildGroupResolver } from '@yorkie-js/sdk/src/document/schema/tree-validator';

/**
 * `FlatTextType` is the marker type that opens a text node.
 */
export const FlatTextType = 'text';

/**
 * The table roles of `FlatTreeRule.tableRole`.
 */
export const FlatTableRoleTable = 'table';
export const FlatTableRoleRow = 'row';
export const FlatTableRoleCell = 'cell';

/**
 * `FlatTreeRule` is a tree node rule of a FlatTree's view schema: `nodeType`,
 * `content`, `marks` and `group` are those of a project schema's
 * `TreeNodeRule`; `tableRole` ("table", "row", "cell" or empty) names the
 * grid types, and `scoped` marks a container that takes what was put inside
 * it away with it (a type with a table role is scoped anyway). `marks` is
 * kept, not read.
 */
export type FlatTreeRule = TreeNodeRule;

/**
 * `InvalidFlatTreeRules` starts the message of the error rules that make no
 * view schema are refused with (Go's ErrInvalidFlatTreeRules).
 */
export const InvalidFlatTreeRules = 'invalid flat tree rules';

/**
 * `invalidRules` returns the error of rules that make no view schema.
 */
function invalidRules(why: string): YorkieError {
  return new YorkieError(
    Code.ErrInvalidArgument,
    `${InvalidFlatTreeRules}: ${why}`,
  );
}

/**
 * `isInvalidFlatTreeRules` tells whether the error refuses rules that make
 * no view schema.
 */
export function isInvalidFlatTreeRules(err: unknown): boolean {
  return (
    err instanceof YorkieError &&
    err.code === Code.ErrInvalidArgument &&
    err.message.startsWith(InvalidFlatTreeRules)
  );
}

/**
 * `FlatGrid` names the table types. `row` and `cell` are always named;
 * `table` may be empty, when no type is only a table (a block that is a
 * table or a paragraph): a table is then a node that holds a row.
 */
export type FlatGrid = { table: string; row: string; cell: string };

/**
 * `FlatSchema` is what the view corrects with, derived from the tree's rules
 * by `newFlatSchema`; undefined corrects nothing. `accept[type]` lists the
 * children a type takes (missing: any); `atomic` types take none; `default`
 * is the child a container is filled with; `required` containers must hold
 * one; `scoped` containers take what was put inside them away with them.
 */
export type FlatSchema = {
  accept: Map<string, Array<string>>;
  atomic: Set<string>;
  default: Map<string, string>;
  required: Set<string>;
  scoped: Set<string>;
  /** the row and cell types, and the table type if there is one */
  grid?: FlatGrid;
};

/**
 * `utf16Len` is the length of the string in UTF-16 code units.
 */
function utf16Len(s: string | undefined): number {
  return s ? s.length : 0;
}

/**
 * `flatRuleDataSize` is what the rule adds to its tree's data: its strings
 * as UTF-16 (2 bytes a unit) and one byte when scoped, as Go counts it.
 */
function flatRuleDataSize(r: FlatTreeRule): number {
  let size = 0;
  for (const s of [r.nodeType, r.content, r.marks, r.group, r.tableRole]) {
    size += utf16Len(s) * 2;
  }
  if (r.scoped) {
    size++;
  }
  return size;
}

/**
 * `flatRulesDataSize` is the data the rules add to their tree.
 */
export function flatRulesDataSize(
  rules: Array<FlatTreeRule> | undefined,
): DataSize {
  let data = 0;
  for (const r of rules ?? []) {
    data += flatRuleDataSize(r);
  }
  return { data, meta: 0 };
}

/**
 * `copyFlatTreeRules` copies the rules into plain rule objects, keeping only
 * the fields of a rule (`tableRole` and `scoped` only when set).
 */
export function copyFlatTreeRules(
  rules: Array<FlatTreeRule>,
): Array<FlatTreeRule> {
  return rules.map((r) => {
    const out: FlatTreeRule = {
      nodeType: r.nodeType ?? '',
      content: r.content ?? '',
      marks: r.marks ?? '',
      group: r.group ?? '',
    };
    if (r.tableRole) {
      out.tableRole = r.tableRole;
    }
    if (r.scoped) {
      out.scoped = true;
    }
    return out;
  });
}

/**
 * `newFlatSchema` derives the view schema of the rules (undefined for no
 * rules):
 *
 * - `accept[type]`: the types its content names (groups resolved), in
 *   expression order, without repeats. A type with no rule has no entry and
 *   takes anything.
 * - `atomic`: its content is empty and it is not the text type (proto3
 *   cannot tell an empty content from none, so a listed type with no content
 *   is a leaf).
 * - `default[type]`: the first type that can come first in its content and
 *   is not the text type, as ProseMirror's ContentMatch.defaultType.
 * - `required`: its content matches no children (e.g. "li+").
 * - `scoped`: scoped, or has a table role.
 * - `grid`: the types of the roles row and cell, and of table if a type has
 *   it. With no table type, a table is a node that holds a row.
 *
 * It throws on a rule with no node type, two rules of one type, content that
 * does not parse, an unknown table role, two types of one role, a grid that
 * misses the row or the cell role, or roles that disagree: a row whose
 * content does not name the cell type, or a table whose content does not
 * name the row type.
 */
export function newFlatSchema(
  rules: Array<FlatTreeRule> | undefined,
): FlatSchema | undefined {
  if (!rules || !rules.length) {
    return;
  }
  const resolve = buildGroupResolver(
    rules.map((r) => ({ nodeType: r.nodeType, group: r.group })),
  );
  const s: FlatSchema = {
    accept: new Map(),
    atomic: new Set(),
    default: new Map(),
    required: new Set(),
    scoped: new Set(),
  };
  const seen = new Set<string>();
  const roles = new Map<string, string>();
  for (const r of rules) {
    if (!r.nodeType) {
      throw invalidRules('rule without node_type');
    }
    if (seen.has(r.nodeType)) {
      throw invalidRules(`two rules of "${r.nodeType}"`);
    }
    seen.add(r.nodeType);
    let expr;
    try {
      expr = parseContentExpression(r.content ?? '');
    } catch (e) {
      throw invalidRules(
        `content of "${r.nodeType}": ${e instanceof Error ? e.message : e}`,
      );
    }
    const role = r.tableRole ?? '';
    switch (role) {
      case '':
        break;
      case FlatTableRoleTable:
      case FlatTableRoleRow:
      case FlatTableRoleCell: {
        const other = roles.get(role);
        if (other !== undefined) {
          throw invalidRules(
            `"${other}" and "${r.nodeType}" both have table_role "${role}"`,
          );
        }
        roles.set(role, r.nodeType);
        break;
      }
      default:
        throw invalidRules(`table_role "${role}" of "${r.nodeType}"`);
    }
    if (r.scoped || role) {
      s.scoped.add(r.nodeType);
    }

    if (expr.type === 'sequence' && !expr.children?.length) {
      if (r.nodeType !== FlatTextType) {
        s.atomic.add(r.nodeType);
      }
      continue;
    }
    s.accept.set(r.nodeType, contentExprNames(expr, resolve));
    for (const typ of contentExprFirst(expr, resolve)) {
      if (typ !== FlatTextType) {
        s.default.set(r.nodeType, typ);
        break;
      }
    }
    if (!contentExprNullable(expr)) {
      s.required.add(r.nodeType);
    }
  }
  if (!roles.size) {
    return s;
  }
  const row = roles.get(FlatTableRoleRow) ?? '';
  const cell = roles.get(FlatTableRoleCell) ?? '';
  const table = roles.get(FlatTableRoleTable) ?? '';
  if (!row || !cell) {
    throw invalidRules('a grid needs row and cell roles');
  }
  if (!(s.accept.get(row) ?? []).includes(cell)) {
    throw invalidRules(`row "${row}" does not take cell "${cell}"`);
  }
  if (table && !(s.accept.get(table) ?? []).includes(row)) {
    throw invalidRules(`table "${table}" does not take row "${row}"`);
  }
  s.grid = { table, row, cell };
  return s;
}

/**
 * `textOnly` tells whether a type takes text and nothing else (its content
 * names only the text type, e.g. inline-text: "text*"). Its characters are
 * its text node: they carry no text marker, and the view opens an implicit
 * text node for them.
 */
export function textOnly(s: FlatSchema | undefined, type: string): boolean {
  if (!s) {
    return false;
  }
  const list = s.accept.get(type);
  return !!list && list.length === 1 && list[0] === FlatTextType;
}

/**
 * `accepts` tells whether parent takes child.
 */
export function accepts(
  s: FlatSchema | undefined,
  parent: string,
  child: string,
): boolean {
  if (!s) {
    return true;
  }
  if (s.atomic.has(parent)) {
    return false;
  }
  const list = s.accept.get(parent);
  if (!list) {
    return true;
  }
  return list.includes(child);
}

/**
 * `maxFlatWrapping` is the most virtual nodes one wrapping fills in.
 */
const maxFlatWrapping = 8;

/**
 * `wrapping` is the shortest chain of types from parent down to one that
 * takes child (undefined when none). It searches the accept graph
 * breadth-first, as ProseMirror's findWrapping does: from each type its
 * default child first, then the types its accept lists in schema order, so
 * the default chain wins among chains of the same length. Text and atomic
 * types wrap nothing.
 */
export function wrapping(
  s: FlatSchema | undefined,
  parent: string,
  child: string,
): Array<string> | undefined {
  if (!s) {
    return;
  }
  type Step = { typ: string; prev: number; length: number };
  const queue: Array<Step> = [{ typ: parent, prev: -1, length: 0 }];
  const seen = new Set<string>([parent]);
  for (let i = 0; i < queue.length; i++) {
    const cur = queue[i];
    if (cur.length === maxFlatWrapping) {
      continue;
    }
    const next: Array<string> = [];
    const d = s.default.get(cur.typ);
    if (d !== undefined) {
      next.push(d);
    }
    next.push(...(s.accept.get(cur.typ) ?? []));
    for (const typ of next) {
      if (
        seen.has(typ) ||
        typ === FlatTextType ||
        s.atomic.has(typ) ||
        !accepts(s, cur.typ, typ)
      ) {
        continue;
      }
      seen.add(typ);
      queue.push({ typ, prev: i, length: cur.length + 1 });
      if (!accepts(s, typ, child)) {
        continue;
      }
      const out: Array<string> = [];
      for (let k = queue.length - 1; k > 0; k = queue[k].prev) {
        out.push(queue[k].typ);
      }
      return out.reverse();
    }
  }
  return;
}
