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
 * The judgments of the tree test space, as yorkie's
 * test/conformance/space_test.go, space_judge_test.go and
 * space_flat_test.go have them: keep the two in step, so a JS run record
 * can be compared with a Go one cell by cell.
 *
 *   L2  preservedScript  no text lost or duplicated
 *   L3  xmlShapeOf       empty elements, text under the root, mixed parents
 *   L3s judgeSchema      the final view against the context's schema
 *   L4  snapContinues    the run with replicas reloaded from snapshots
 *   L5  eventsJudge      the change events rebuild the view after
 */
import { Document } from '@yorkie-js/sdk/src/document/document';
import { Tree } from '@yorkie-js/sdk/src/yorkie';
import type { TreeNode } from '@yorkie-js/sdk/src/document/crdt/tree';
import type { FlatTreeRule } from '@yorkie-js/sdk/src/document/crdt/flat_rules';
import { newFlatSchema } from '@yorkie-js/sdk/src/document/crdt/flat_rules';
import {
  EvNode,
  FlatTreeChange,
  flatTreeChanges,
} from '@yorkie-js/sdk/src/document/crdt/flat_events';
import {
  replay,
  runScript,
  Script,
  ScriptNode,
  setFlatEventHook,
  Step,
} from './runner';

/**
 * `usesCellOps` tells whether raw script steps merge cells or set a cell
 * span, which no engine runs yet. It reads the steps before `parseScript`,
 * which does not know those ops.
 */
export function usesCellOps(steps: unknown): boolean {
  if (!Array.isArray(steps)) return false;
  for (const st of steps) {
    if (typeof st !== 'object' || st === null) continue;
    const { op, ops } = st as { op?: unknown; ops?: unknown };
    if (op === 'mergeCells' || op === 'setCellSpan' || usesCellOps(ops)) {
      return true;
    }
  }
  return false;
}

/** `SpaceL3` is the shape of the final tree. */
export type SpaceL3 = { empty: number; textAtRoot: number; mixed: number };

const tokRe = /<(\/?)([a-zA-Z0-9_-]+)[^>]*?(\/?)>|[^<]+/g;

/**
 * `xmlShapeOf` counts empty elements, text directly under the root and
 * parents holding both text and elements in a final XML (Go's shapeOf).
 */
export function xmlShapeOf(xml: string): SpaceL3 {
  type Frame = { hasText: boolean; hasElem: boolean; children: number };
  const l3: SpaceL3 = { empty: 0, textAtRoot: 0, mixed: 0 };
  const stack: Array<Frame> = [];
  for (const m of xml.matchAll(tokRe)) {
    if (!m[2]) {
      if (stack.length === 1) l3.textAtRoot++;
      if (stack.length > 0) {
        stack[stack.length - 1].hasText = true;
        stack[stack.length - 1].children++;
      }
    } else if (m[1] === '/') {
      const top = stack.pop()!;
      if (top.children === 0 && stack.length > 0) l3.empty++;
      if (top.hasText && top.hasElem) l3.mixed++;
    } else if (m[3] === '/') {
      if (stack.length > 0) {
        stack[stack.length - 1].hasElem = true;
        stack[stack.length - 1].children++;
      }
      l3.empty++;
    } else {
      if (stack.length > 0) {
        stack[stack.length - 1].hasElem = true;
        stack[stack.length - 1].children++;
      }
      stack.push({ hasText: false, hasElem: false, children: 0 });
    }
  }
  return l3;
}

/**
 * `DocSchema` is the content rule of one test-space context: the children
 * each type takes ("text" for characters), the types that hold nothing,
 * the types that must hold something, and an attribute whose values must
 * not repeat.
 */
type DocSchema = {
  accept: Record<string, Array<string>>;
  atomic: Set<string>;
  required: Set<string>;
  unique: string;
};

const SpaceDocSchemas: Record<'plain' | 'zero', DocSchema> = {
  plain: {
    accept: {
      root: ['p', 'h1', 'ul', 'table'],
      p: ['text', 'span', 'img'],
      h1: ['text', 'span', 'img'],
      span: ['text'],
      ul: ['li'],
      li: ['p', 'ul'],
      table: ['tr'],
      tr: ['td'],
      td: ['p'],
    },
    atomic: new Set(['img']),
    required: new Set(['ul', 'li', 'table', 'tr', 'td']),
    unique: '',
  },
  zero: {
    accept: {
      content: ['paragraph', 'table'],
      paragraph: ['inline-text', 'inline-image'],
      'inline-text': ['text'],
      table: ['table-row'],
      'table-row': ['table-cell'],
      'table-cell': ['paragraph'],
    },
    atomic: new Set(['inline-image']),
    required: new Set(['table', 'table-row', 'table-cell']),
    unique: 'id',
  },
};

/**
 * `contextSchema` is the schema of a test-space script by its id
 * (a/<context>/... or fz/<context>/...), undefined outside the contexts.
 */
export function contextSchema(id: string): DocSchema | undefined {
  const parts = id.split('/');
  if (parts.length < 2 || (parts[0] !== 'a' && parts[0] !== 'fz')) return;
  switch (parts[1]) {
    case 'C1':
    case 'C2':
    case 'C3':
    case 'C4':
    case 'C6':
    case 'C7':
      return SpaceDocSchemas.plain;
    case 'C5':
      return SpaceDocSchemas.zero;
  }
  return;
}

/**
 * `SpaceSchemaL3` is the L3 judgment: ok when the final view breaks no
 * rule, v the broken rules with their counts (keys sorted, as Go marshals
 * a map).
 */
export type SpaceSchemaL3 = { ok: boolean; v?: Record<string, number> };

const xmlTokRe = /<(\/?)([a-zA-Z0-9_-]+)([^>]*?)(\/?)>|[^<]+/g;
const attrRe = /([a-zA-Z0-9_.-]+)="([^"]*)"/g;

/**
 * `judgeSchema` checks a final view XML against a schema.
 */
export function judgeSchema(sc: DocSchema, xml: string): SpaceSchemaL3 {
  type Frame = { typ: string; children: number };
  const v = new Map<string, number>();
  const note = (k: string) => v.set(k, (v.get(k) ?? 0) + 1);
  const seen = new Set<string>();
  const stack: Array<Frame> = [];
  const child = (typ: string) => {
    if (!stack.length) return;
    const top = stack[stack.length - 1];
    top.children++;
    if (sc.atomic.has(top.typ)) {
      note(`atomHolds:${top.typ}`);
    } else if (!(sc.accept[top.typ] ?? []).includes(typ)) {
      note(`notAllowed:${top.typ}>${typ}`);
    }
  };
  for (const m of xml.matchAll(xmlTokRe)) {
    if (!m[2]) {
      child('text');
    } else if (m[1] === '/') {
      const top = stack.pop()!;
      if (top.children === 0 && sc.required.has(top.typ)) {
        note(`empty:${top.typ}`);
      }
    } else {
      child(m[2]);
      if (sc.unique) {
        for (const a of m[3].matchAll(attrRe)) {
          if (a[1] !== sc.unique) continue;
          if (seen.has(a[2])) note(`dup:${sc.unique}`);
          seen.add(a[2]);
        }
      }
      if (m[4] === '/') {
        if (sc.required.has(m[2])) note(`empty:${m[2]}`);
        continue;
      }
      stack.push({ typ: m[2], children: 0 });
    }
  }
  if (!v.size) return { ok: true };
  const out: Record<string, number> = {};
  for (const k of [...v.keys()].sort()) out[k] = v.get(k)!;
  return { ok: false, v: out };
}

/**
 * `tokensOf` lists the root's index tokens: an element's open and close
 * (null), and each character (code point, as Go's runes) of a text.
 */
function tokensOf(n: ScriptNode, out: Array<string | null>, root: boolean) {
  if (n.type === 'text') {
    out.push(...Array.from((n as { value: string }).value));
    return;
  }
  if (!root) out.push(null);
  for (const c of (n as { children?: Array<ScriptNode> }).children ?? []) {
    tokensOf(c, out, false);
  }
  if (!root) out.push(null);
}

/**
 * `textOfNodes` is the text the nodes hold, in order.
 */
function textOfNodes(ns: Array<ScriptNode>): string {
  let out = '';
  const walk = (n: ScriptNode) => {
    if (n.type === 'text') {
      out += (n as { value: string }).value;
      return;
    }
    for (const c of (n as { children?: Array<ScriptNode> }).children ?? []) {
      walk(c);
    }
  };
  ns.forEach(walk);
  return out;
}

/**
 * `Contribution` is what one op of a replica adds to and removes from the
 * text: the initial tokens it removed and the text it inserted.
 */
type Contribution = {
  removed: Array<number>;
  inserted: string;
  active: boolean;
};

/**
 * `contributions` replays a script's steps as each replica's
 * contributions, undone or not; undefined when the script is not one L2
 * can judge.
 */
function contributions(
  steps: Array<Step>,
  ntoks: number,
): Map<number, Array<Contribution>> | undefined {
  const ops = new Map<number, Array<Contribution>>();
  const redo = new Map<number, Array<Contribution>>();
  const listOf = (m: Map<number, Array<Contribution>>, r: number) => {
    if (!m.has(r)) m.set(r, []);
    return m.get(r)!;
  };
  let delivered = false;
  const first = new Set<number>();
  for (const st of steps) {
    switch (st.op) {
      case 'exchange':
      case 'pull':
      case 'sync':
        delivered = true;
        break;
      case 'snapshot':
      case 'expect':
        break;
      case 'edit':
      case 'style':
      case 'removeStyle': {
        const c: Contribution = { removed: [], inserted: '', active: true };
        if (
          (delivered && st.op === 'edit') ||
          (!delivered && first.has(st.r))
        ) {
          return;
        }
        if (!delivered) {
          first.add(st.r);
          if (st.op === 'edit') {
            if (st.from < 0 || st.to > ntoks || st.from > st.to) return;
            for (let i = st.from; i < st.to; i++) c.removed.push(i);
            c.inserted = (st.text ?? '') + textOfNodes(st.contents ?? []);
          }
        }
        listOf(ops, st.r).push(c);
        break;
      }
      case 'near': {
        if (!delivered) return;
        const c: Contribution = { removed: [], inserted: '', active: true };
        if (st.do === 'type') c.inserted = st.text ?? '';
        listOf(ops, st.r).push(c);
        break;
      }
      case 'undo': {
        const list = listOf(ops, st.r);
        for (let i = list.length - 1; i >= 0; i--) {
          if (list[i].active) {
            list[i].active = false;
            listOf(redo, st.r).push(list[i]);
            break;
          }
        }
        break;
      }
      case 'redo': {
        const list = listOf(redo, st.r);
        if (list.length) list.pop()!.active = true;
        break;
      }
      default:
        return;
    }
  }
  return ops;
}

/**
 * `sameRunes` compares the characters a text should have with a text, as
 * counts; the detail names what was lost and what came extra.
 */
function sameRunes(want: Map<string, number>, text: string): [boolean, string] {
  const got = new Map<string, number>();
  for (const c of text) got.set(c, (got.get(c) ?? 0) + 1);
  const lost: Array<string> = [];
  const extra: Array<string> = [];
  for (const [c, n] of want) {
    const g = got.get(c) ?? 0;
    if (g < n) lost.push(c.repeat(n - g));
  }
  for (const [c, n] of got) {
    const w = want.get(c) ?? 0;
    if (w < n) extra.push(c.repeat(n - w));
  }
  lost.sort();
  extra.sort();
  if (!lost.length && !extra.length) return [true, ''];
  return [false, `lost=${lost.join('')} extra=${extra.join('')}`];
}

/**
 * `preservedScript` is L2 over a whole script. The ops before the first
 * delivery (exchange, pull or sync) are on the initial tree, at most one
 * per replica; after it a replica may only type next to a marker (near),
 * split or style, undo and redo. The final text must then be the initial
 * characters no active op removed plus the text every active op inserted:
 * undo deactivates the replica's last active op, redo reactivates it.
 * It returns undefined when the script is not one L2 judges.
 */
export function preservedScript(
  s: Script,
  finalXML: string,
): [boolean, string] | undefined {
  if (typeof s.init !== 'object') return;
  const toks: Array<string | null> = [];
  tokensOf(s.init, toks, true);
  const ops = contributions(s.steps, toks.length);
  if (!ops) return;
  const removed = new Array<boolean>(toks.length).fill(false);
  const want = new Map<string, number>();
  const add = (c: string) => want.set(c, (want.get(c) ?? 0) + 1);
  for (const list of ops.values()) {
    for (const c of list) {
      if (!c.active) continue;
      for (const i of c.removed) removed[i] = true;
      for (const ch of c.inserted) add(ch);
    }
  }
  toks.forEach((c, i) => {
    if (c !== null && !removed[i]) add(c);
  });
  return sameRunes(want, finalXML.replace(/<[^>]*>/g, ''));
}

/**
 * `hasHistory` tells whether a script undoes or redoes (a snapshot does not
 * carry the history, so L4 does not apply to it).
 */
export function hasHistory(s: Script): boolean {
  return s.steps.some((st) => st.op === 'undo' || st.op === 'redo');
}

/**
 * `snapContinues` is L4. As Go's, it runs the script with the
 * snapEveryExchange option, which the runner applies to the `minvv` replay
 * only (Go's RunWith), so the views compared are the `off` replay's and L4
 * fails when the snapshot-reloading replay errors.
 */
export function snapContinues(
  s: Script,
  want: Array<string>,
): [boolean, string] {
  const r = runScript(s, { snapEveryExchange: true });
  if (r.result === 'error') return [false, `error: ${r.error ?? ''}`];
  if (r.xml.length !== want.length) return [false, 'replicas differ'];
  for (let i = 0; i < want.length; i++) {
    if (r.xml[i] !== want[i]) return [false, `d${i + 1} ${r.xml[i]}`];
  }
  return [true, ''];
}

/**
 * `toTreeNode` copies a view node into a fresh Tree node.
 */
function toTreeNode(n: EvNode): TreeNode {
  return JSON.parse(JSON.stringify(n)) as TreeNode;
}

/**
 * `v1Apply` builds root as a Tree, applies the changes as a binding would
 * and returns the XML; it throws what the Tree throws.
 */
export function v1Apply(root: EvNode, changes: Array<FlatTreeChange>): string {
  const doc = new Document<{ t: Tree }>('events');
  const node = toTreeNode(root) as TreeNode & { children?: Array<TreeNode> };
  node.children = node.children ?? [];
  doc.update((r) => {
    r.t = new Tree(node as ConstructorParameters<typeof Tree>[0]);
  });
  if (changes.length) {
    doc.update((r) => {
      for (const c of changes) {
        if (c.attributes && Object.keys(c.attributes).length) {
          r.t.style(c.from, c.to, c.attributes);
        } else if (c.removedKeys && c.removedKeys.length) {
          r.t.removeStyle(c.from, c.to, c.removedKeys);
        } else if (!c.value || !c.value.length) {
          r.t.edit(c.from, c.to, undefined, c.splitLevel ?? 0);
        } else if (!c.splitLevel && c.value.some(mixed)) {
          // JS's Tree rejects an element whose children mix text and
          // elements (yorkie's takes it), so such content goes in a node
          // at a time, which builds the same tree.
          r.t.edit(c.from, c.to);
          let at = c.from;
          for (const n of c.value) at = insertNode(r.t, at, n);
        } else if (c.value.length === 1) {
          r.t.edit(c.from, c.to, toTreeNode(c.value[0]), c.splitLevel ?? 0);
        } else {
          r.t.editBulk(
            c.from,
            c.to,
            c.value.map(toTreeNode),
            c.splitLevel ?? 0,
          );
        }
      }
    });
  }
  return doc.getRoot().t.toXML();
}

/**
 * `mixed` tells whether a node or one of its descendants is an element
 * whose children mix text and elements.
 */
function mixed(n: EvNode): boolean {
  const kids = n.children ?? [];
  const texts = kids.filter((k) => k.type === 'text').length;
  return (texts > 0 && texts < kids.length) || kids.some(mixed);
}

/**
 * `insertNode` inserts n at index `at` of t a node at a time and returns
 * the index after it.
 */
function insertNode(t: Tree, at: number, n: EvNode): number {
  if (n.type === 'text') {
    t.edit(at, at, toTreeNode(n));
    return at + (n.value ?? '').length;
  }
  const shell = toTreeNode({ ...n, children: [] });
  t.edit(at, at, shell);
  let inner = at + 1;
  for (const k of n.children ?? []) inner = insertNode(t, inner, k);
  return inner + 1;
}

/**
 * `tryApply` is v1Apply with a throw as undefined.
 */
function tryApply(
  root: EvNode,
  changes: Array<FlatTreeChange>,
): string | undefined {
  try {
    return v1Apply(root, changes);
  } catch {
    return;
  }
}

/**
 * `eventsJudge` is L5: while the script runs (off mode), every remote pack
 * and undo or redo is turned into change events, and applying them to the
 * view before must give the view after (the fine changes, or the block
 * fallback). It returns whether every event held and the kinds seen.
 */
export function eventsJudge(
  s: Script,
  rules: Array<FlatTreeRule> | undefined,
): [boolean, string] {
  const schema = newFlatSchema(rules);
  const stats = new Map<string, number>();
  const note = (k: string) => stats.set(k, (stats.get(k) ?? 0) + 1);
  setFlatEventHook((_kind, before, after) => {
    const { fine, block } = flatTreeChanges(schema, before, after);
    if (!block.length) return;
    const want = tryApply(after, []);
    if (want === undefined) {
      note('after-unbuildable');
      return;
    }
    if (fine.length) {
      if (tryApply(before, fine) === want) {
        note('fine');
        return;
      }
      note('fine-rejected');
    }
    if (tryApply(before, block) === want) {
      note('block');
      return;
    }
    note('BLOCK-FAILED');
  });
  try {
    replay(s, 'off');
  } finally {
    setFlatEventHook(undefined);
  }
  const ok = !stats.get('BLOCK-FAILED') && !stats.get('after-unbuildable');
  const ks = [...stats].map(([k, n]) => `${k}=${n}`).sort();
  return [ok, ks.join(' ')];
}
