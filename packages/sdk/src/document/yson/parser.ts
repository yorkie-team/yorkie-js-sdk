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

import { Code, YorkieError } from '@yorkie-js/sdk/src/util/error';
import type {
  YSONValue,
  YSONText,
  YSONTree,
  YSONTextNode,
  YSONTreeNode,
  YSONInt,
  YSONLong,
  YSONDate,
  YSONBinData,
  YSONCounter,
  YSONDedupCounter,
  YSONFlatTree,
  YSONFlatTreeRule,
} from './types';
import type { TreeNodeRule } from '@yorkie-js/schema/src/rulesets';
import { newFlatSchema } from '@yorkie-js/sdk/src/document/crdt/flat_rules';

/**
 * `parse` parses a YSON string into a typed JavaScript object.
 *
 * YSON extends JSON to support Yorkie CRDT types:
 * - `Text([...])` for Text CRDT
 * - `Tree(...)` for Tree CRDT
 * - `FlatTree({"root":...,"rules":[...]})` for FlatTree CRDT
 * - Standard JSON for primitives, objects, and arrays
 *
 * @param yson - YSON formatted string
 * @returns Parsed YSONValue
 * @throws YorkieError if parsing fails
 *
 * @example
 * ```typescript
 * const data = parse('{"content":Text([{"val":"Hi"}])}');
 * // { content: { type: 'Text', nodes: [{ val: 'Hi' }] } }
 *
 * // With type parameter:
 * const data = parse<{ content: YSONText }>('{"content":Text([{"val":"Hi"}])}');
 * // data.content is now typed as YSONText
 * ```
 */
export function parse<T = YSONValue>(yson: string): T {
  try {
    // Preprocess YSON string to handle special types
    const processed = preprocessYSON(yson);

    // Parse as JSON
    const parsed = JSON.parse(processed);

    // Post-process to restore type information
    return postprocessValue(parsed) as T;
  } catch (err) {
    throw new YorkieError(
      Code.ErrInvalidArgument,
      `Failed to parse YSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * `preprocessYSON` converts YSON special syntax to JSON-compatible format.
 *
 * Transformations:
 * - `Text([...])` → `{"__yson_type":"Text","__yson_data":[...]}`
 * - `Tree(...)` → `{"__yson_type":"Tree","__yson_data":...}`
 * - `Int(42)` → `{"__yson_type":"Int","__yson_data":42}`
 * - `Long(64)` → `{"__yson_type":"Long","__yson_data":64}`
 * - `Date("...")` → `{"__yson_type":"Date","__yson_data":"..."}`
 * - `BinData("...")` → `{"__yson_type":"BinData","__yson_data":"..."}`
 * - `DedupCounter(Int(15),"b64")` → `{"__yson_type":"DedupCounter","__yson_data":{"__yson_type":"Int","__yson_data":15},"__yson_registers":"b64"}`
 * - `Counter(Int(10))` → `{"__yson_type":"Counter","__yson_data":{"__yson_type":"Int","__yson_data":10}}`
 */
/**
 * `ysonConstructors` lists the YSON type constructor names the scanner
 * recognizes. Longer names are listed before their suffixes (e.g.
 * `DedupCounter` before `Counter`) so the scanner prefers the longest match.
 */
const ysonConstructors = [
  'DedupCounter',
  'Counter',
  'BinData',
  'Date',
  'Long',
  'Int',
  'Text',
  'FlatTree',
  'Tree',
];

/**
 * `reservedKeyPrefix` is the key namespace `preprocessYSON` emits its markers
 * in: `__yson_type`, `__yson_data` and `__yson_registers`. Because the markers
 * are plain JSON keys, a key the input itself writes in this namespace would be
 * read back as a marker, so such keys are escaped on the way in and restored on
 * the way out.
 */
const reservedKeyPrefix = '__yson_';

/**
 * `escapedKeyPrefix` is what an input key in the reserved namespace is prefixed
 * with. It starts with `reservedKeyPrefix` itself, which is what makes the
 * escape injective: a key already spelled `__yson_esc_x` is escaped in turn, to
 * `__yson_esc___yson_esc_x`, and strips back to exactly what it was.
 */
const escapedKeyPrefix = '__yson_esc_';

/**
 * `escapeKey` returns `key` in a namespace the marker reader never looks at.
 */
function escapeKey(key: string): string {
  return key.startsWith(reservedKeyPrefix) ? escapedKeyPrefix + key : key;
}

/**
 * `unescapeKey` undoes `escapeKey`.
 */
function unescapeKey(key: string): string {
  return key.startsWith(escapedKeyPrefix)
    ? key.slice(escapedKeyPrefix.length)
    : key;
}

/**
 * `defineKey` writes `val` under `key` as an own data property of `target`.
 *
 * Every key here comes from the parsed document, so plain assignment would
 * hand a key named `__proto__` to the object's own setter and replace the
 * result's prototype instead of recording a key. `JSON.parse` makes such a key
 * an inert own property; this keeps it one.
 */
function defineKey(target: Record<string, any>, key: string, val: any): void {
  Object.defineProperty(target, key, {
    value: val,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/**
 * `unescapeKeys` returns a copy of `value` with every object key unescaped, at
 * any depth. The `attrs` of a text or tree node are user data that reaches the
 * output without going through the object branch of `postprocessValue`, and
 * `preprocessYSON` escapes keys in key position wherever they appear, so an
 * attribute's own value can hold escaped keys too.
 */
function unescapeKeys<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => unescapeKeys(item)) as unknown as T;
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const result: Record<string, any> = {};
  for (const [key, val] of Object.entries(value)) {
    defineKey(result, unescapeKey(key), unescapeKeys(val));
  }
  return result as T;
}

/**
 * `isIdentChar` reports whether `ch` can appear inside an identifier. Used to
 * ensure a constructor keyword is matched at a token boundary, not as the tail
 * of some longer word.
 */
function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

/**
 * `scanStringLiteral` returns the index just past the JSON string literal that
 * starts at `start` (which must point at the opening quote), honouring `\"`
 * escapes, together with whether the literal was closed. A literal ending in an
 * escaped quote is indistinguishable from a closed one by index alone, so
 * callers that must reject truncated input need the flag.
 */
function scanStringLiteral(s: string, start: number): [number, boolean] {
  let i = start + 1;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '"') {
      return [i + 1, true];
    }
    i++;
  }
  return [s.length, false];
}

/**
 * `skipString` returns the index just past the JSON string literal that starts
 * at `start` (which must point at the opening quote), honouring `\"` escapes.
 */
function skipString(s: string, start: number): number {
  const [end, closed] = scanStringLiteral(s, start);
  if (!closed) {
    throw new YorkieError(
      Code.ErrInvalidArgument,
      'unterminated string literal',
    );
  }
  return end;
}

/**
 * `findMatchingParen` returns the index of the `)` that closes the `(` whose
 * argument begins at `start`. Parentheses inside string literals are ignored,
 * so the boundary is found by depth counting rather than a fixed-arity pattern.
 * `name` is the constructor being scanned, used to name it in errors.
 */
function findMatchingParen(s: string, start: number, name: string): number {
  let depth = 1;
  let i = start;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '"') {
      const [end, closed] = scanStringLiteral(s, i);
      if (!closed) {
        throw new YorkieError(
          Code.ErrInvalidArgument,
          `${name} has an unterminated string`,
        );
      }
      i = end;
      continue;
    }
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
    i++;
  }
  throw new YorkieError(
    Code.ErrInvalidArgument,
    `${name} has unbalanced parentheses`,
  );
}

/**
 * `matchingOpen` returns the opening bracket that `closer` closes, or
 * `undefined` if `closer` is not a closing bracket.
 */
function matchingOpen(closer: string): string | undefined {
  switch (closer) {
    case ')':
      return '(';
    case ']':
      return '[';
    case '}':
      return '{';
    default:
      return undefined;
  }
}

/**
 * `splitConstructorArgs` splits the text between a constructor's parentheses
 * into its top-level arguments, rejecting text that is not a well-formed
 * argument list.
 *
 * The bracket check is what keeps an argument inside the marker object it is
 * emitted into. `findMatchingParen` balances only parentheses, so without it a
 * stray `}` would close the marker object early and the text after it would
 * escape into the parent: `Int(1},"y":{"a":2)` would parse to an object
 * carrying a `y` key that was never in the document.
 */
function splitConstructorArgs(name: string, s: string): Array<string> {
  const args: Array<string> = [];
  const stack: Array<string> = [];
  let start = 0;
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '"') {
      // Defence in depth: `preprocessYSON` only reaches here once
      // `findMatchingParen` has closed the argument, which it cannot do while
      // a literal inside it is unterminated. The check keeps this function
      // correct on its own terms if that ever changes.
      const [end, closed] = scanStringLiteral(s, i);
      if (!closed) {
        throw new YorkieError(
          Code.ErrInvalidArgument,
          `${name} has an unterminated string`,
        );
      }
      i = end;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      stack.push(ch);
    } else if (ch === ')' || ch === ']' || ch === '}') {
      if (stack.pop() !== matchingOpen(ch)) {
        throw new YorkieError(
          Code.ErrInvalidArgument,
          `${name} has unbalanced brackets`,
        );
      }
    } else if (ch === ',' && stack.length === 0) {
      args.push(s.slice(start, i).trim());
      start = i + 1;
    }
    i++;
  }

  if (stack.length !== 0) {
    throw new YorkieError(
      Code.ErrInvalidArgument,
      `${name} has unbalanced brackets`,
    );
  }

  args.push(s.slice(start).trim());
  return args;
}

/**
 * `isStringLiteral` reports whether `s` is exactly one complete JSON string
 * literal, with nothing before or after it.
 */
function isStringLiteral(s: string): boolean {
  if (s.length < 2 || s[0] !== '"') {
    return false;
  }
  const [end, closed] = scanStringLiteral(s, 0);
  return closed && end === s.length;
}

/**
 * `isKeyPosition` reports whether the string literal ending at `end` is an
 * object key, which in JSON is exactly a literal followed by `:`.
 */
function isKeyPosition(s: string, end: number): boolean {
  let i = end;
  while (i < s.length && /[ \t\n\r]/.test(s[i])) {
    i++;
  }
  return s[i] === ':';
}

/**
 * `escapeKeyLiteral` returns the JSON string literal `literal` with its key
 * escaped if it names the reserved namespace, and unchanged otherwise.
 *
 * The decision is made on the decoded key, not on the source text: a key
 * spelled `"__yson_type"` is the same key as `"__yson_type"` once
 * `JSON.parse` has run, so comparing the raw slice would let the escaped
 * spelling through. A literal that does not decode is passed on verbatim, for
 * `JSON.parse` to report.
 */
function escapeKeyLiteral(literal: string): string {
  let key: string;
  try {
    key = JSON.parse(literal);
  } catch {
    return literal;
  }
  const escaped = escapeKey(key);
  return escaped === key ? literal : JSON.stringify(escaped);
}

/**
 * `matchConstructorAt` returns the constructor name that begins at `i` (when
 * immediately followed by `(` and starting on a token boundary), or `null`.
 */
function matchConstructorAt(s: string, i: number): string | undefined {
  if (isIdentChar(s[i - 1])) {
    return undefined;
  }
  for (const name of ysonConstructors) {
    if (s.startsWith(name, i) && s[i + name.length] === '(') {
      return name;
    }
  }
  return undefined;
}

/**
 * `preprocessYSON` converts YSON special syntax to JSON-compatible format.
 *
 * A single left-to-right pass rewrites constructor literals into their
 * `__yson_type` marker objects. The scanner tracks string literals (so
 * brackets and parentheses inside string values are never counted as
 * structure) and matches constructor arguments by paren depth (so there is no
 * nesting-depth ceiling). Nested constructors such as `Counter(Int(10))` are
 * handled by recursing into the argument content.
 *
 * Every argument is validated before it is interpolated into the marker
 * object it belongs to. An unchecked argument would otherwise reshape the
 * emitted JSON: a second argument becomes a sibling key of the marker object,
 * so `Int(42,"__yson_type":"Long")` would emit a duplicate `__yson_type` and
 * parse as a Long, and a stray `}` would close the marker object early, so
 * `Int(1},"y":{"a":2)` would parse to an object carrying a `y` key that was
 * never in the document.
 *
 * Because the markers are plain JSON keys, an object key the input itself
 * writes in the `__yson_` namespace would be read back as one. Such keys are
 * escaped here and restored by `postprocessValue`, so a document that carries
 * them round-trips rather than being reinterpreted.
 *
 * Transformations:
 * - `Text([...])` → `{"__yson_type":"Text","__yson_data":[...]}`
 * - `Tree(...)` → `{"__yson_type":"Tree","__yson_data":...}`
 * - `Int(42)` → `{"__yson_type":"Int","__yson_data":42}`
 * - `Long(64)` → `{"__yson_type":"Long","__yson_data":64}`
 * - `Date("...")` → `{"__yson_type":"Date","__yson_data":"..."}`
 * - `BinData("...")` → `{"__yson_type":"BinData","__yson_data":"..."}`
 * - `DedupCounter(Int(15),"b64")` → `{"__yson_type":"DedupCounter","__yson_data":{"__yson_type":"Int","__yson_data":15},"__yson_registers":"b64"}`
 * - `Counter(Int(10))` → `{"__yson_type":"Counter","__yson_data":{"__yson_type":"Int","__yson_data":10}}`
 */
function preprocessYSON(yson: string): string {
  let result = '';
  let i = 0;
  while (i < yson.length) {
    const ch = yson[i];

    // Copy string literals verbatim so their contents are never interpreted
    // as structure. A literal in key position is the one exception: a key in
    // the reserved namespace is escaped, so that it cannot be read back as one
    // of the markers emitted below.
    if (ch === '"') {
      const end = skipString(yson, i);
      const literal = yson.slice(i, end);
      result += isKeyPosition(yson, end) ? escapeKeyLiteral(literal) : literal;
      i = end;
      continue;
    }

    const name = matchConstructorAt(yson, i);
    if (name === undefined) {
      result += ch;
      i++;
      continue;
    }

    const argStart = i + name.length + 1;
    const argEnd = findMatchingParen(yson, argStart, name);
    const args = splitConstructorArgs(
      name,
      yson.slice(argStart, argEnd).trim(),
    );

    if (name === 'DedupCounter') {
      if (args.length !== 2) {
        throw new YorkieError(
          Code.ErrInvalidArgument,
          `DedupCounter expects two arguments, got ${args.length}`,
        );
      }
      const [value, registers] = args;
      if (value === '') {
        throw new YorkieError(
          Code.ErrInvalidArgument,
          'DedupCounter expects a value for its first argument',
        );
      }
      if (!isStringLiteral(registers)) {
        throw new YorkieError(
          Code.ErrInvalidArgument,
          'DedupCounter expects a string literal for its registers argument',
        );
      }
      result += `{"__yson_type":"DedupCounter","__yson_data":${preprocessYSON(
        value,
      )},"__yson_registers":${registers}}`;
    } else {
      if (args.length !== 1) {
        throw new YorkieError(
          Code.ErrInvalidArgument,
          `${name} expects one argument, got ${args.length}`,
        );
      }
      if (args[0] === '') {
        throw new YorkieError(
          Code.ErrInvalidArgument,
          `${name} expects one argument, got none`,
        );
      }
      result += `{"__yson_type":"${name}","__yson_data":${preprocessYSON(
        args[0],
      )}}`;
    }

    i = argEnd + 1;
  }

  return result;
}

/**
 * `postprocessValue` recursively processes parsed JSON to restore YSON types.
 */
function postprocessValue(value: any): YSONValue {
  if (value === null || typeof value !== 'object') {
    return value;
  }

  // Check for YSON type markers
  if (value.__yson_type === 'Int' && typeof value.__yson_data === 'number') {
    return {
      type: 'Int',
      value: value.__yson_data,
    } as YSONInt;
  }

  if (value.__yson_type === 'Long' && typeof value.__yson_data === 'number') {
    return {
      type: 'Long',
      value: value.__yson_data,
    } as YSONLong;
  }

  if (value.__yson_type === 'Date' && typeof value.__yson_data === 'string') {
    return {
      type: 'Date',
      value: value.__yson_data,
    } as YSONDate;
  }

  if (
    value.__yson_type === 'BinData' &&
    typeof value.__yson_data === 'string'
  ) {
    return {
      type: 'BinData',
      value: value.__yson_data,
    } as YSONBinData;
  }

  if (
    value.__yson_type === 'DedupCounter' &&
    typeof value.__yson_data === 'object' &&
    typeof value.__yson_registers === 'string'
  ) {
    const counterValue = postprocessValue(value.__yson_data);
    if (
      typeof counterValue === 'object' &&
      counterValue !== null &&
      'type' in counterValue &&
      counterValue.type === 'Int'
    ) {
      return {
        type: 'DedupCounter',
        value: counterValue as YSONInt,
        registers: value.__yson_registers,
      } as YSONDedupCounter;
    }
    throw new YorkieError(
      Code.ErrInvalidArgument,
      'DedupCounter must contain Int',
    );
  }

  if (
    value.__yson_type === 'Counter' &&
    typeof value.__yson_data === 'object'
  ) {
    const counterValue = postprocessValue(value.__yson_data);
    if (
      typeof counterValue === 'object' &&
      counterValue !== null &&
      'type' in counterValue &&
      (counterValue.type === 'Int' || counterValue.type === 'Long')
    ) {
      return {
        type: 'Counter',
        value: counterValue as YSONInt | YSONLong,
      } as YSONCounter;
    }
    throw new YorkieError(
      Code.ErrInvalidArgument,
      'Counter must contain Int or Long',
    );
  }

  if (value.__yson_type === 'Text' && Array.isArray(value.__yson_data)) {
    return {
      type: 'Text',
      nodes: value.__yson_data.map((node: any) => postprocessTextNode(node)),
    } as YSONText;
  }

  if (value.__yson_type === 'FlatTree') {
    return postprocessFlatTree(value.__yson_data);
  }

  if (value.__yson_type === 'Tree' && typeof value.__yson_data === 'object') {
    return {
      type: 'Tree',
      root: postprocessTreeNode(value.__yson_data),
    } as YSONTree;
  }

  // Handle arrays
  if (Array.isArray(value)) {
    return value.map((item) => postprocessValue(item));
  }

  // Handle objects, restoring any key `preprocessYSON` moved out of the
  // reserved namespace.
  const result: any = {};
  for (const [key, val] of Object.entries(value)) {
    defineKey(result, unescapeKey(key), postprocessValue(val));
  }
  return result;
}

/**
 * `postprocessTextNode` processes a text node object.
 */
function postprocessTextNode(node: any): YSONTextNode {
  if (
    typeof node !== 'object' ||
    node === null ||
    typeof node.val !== 'string'
  ) {
    throw new YorkieError(Code.ErrInvalidArgument, 'invalid text node format');
  }

  const result: YSONTextNode = { val: node.val };

  if (node.attrs && typeof node.attrs === 'object') {
    result.attrs = unescapeKeys(node.attrs);
  }

  return result;
}

/**
 * `postprocessFlatTree` processes the data of a FlatTree: its root, and the
 * rules of its view schema. Unknown keys and rules that make no view schema
 * are refused, as Go's parser does.
 */
function postprocessFlatTree(data: any): YSONFlatTree {
  const invalid = (why: string) =>
    new YorkieError(Code.ErrInvalidArgument, `invalid flat tree: ${why}`);
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw invalid('not an object');
  }
  for (const k of Object.keys(data)) {
    if (k !== 'root' && k !== 'rules') {
      throw invalid(`unknown key "${unescapeKey(k)}"`);
    }
  }
  if (typeof data.root !== 'object' || data.root === null) {
    throw invalid('root');
  }
  const tree: YSONFlatTree = {
    type: 'FlatTree',
    root: postprocessTreeNode(data.root),
  };
  if ('rules' in data) {
    if (!Array.isArray(data.rules)) {
      throw invalid('rules');
    }
    const rules: Array<YSONFlatTreeRule> = [];
    for (const raw of data.rules) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw invalid('rule');
      }
      const rule: YSONFlatTreeRule = {
        node_type: '',
        content: '',
        marks: '',
        group: '',
      };
      for (const [k, v] of Object.entries(raw)) {
        if (k === 'scoped') {
          if (typeof v !== 'boolean') {
            throw invalid('rule scoped');
          }
          if (v) {
            rule.scoped = true;
          }
          continue;
        }
        if (typeof v !== 'string') {
          throw invalid(`rule "${k}"`);
        }
        switch (k) {
          case 'node_type':
          case 'content':
          case 'marks':
          case 'group':
            rule[k] = v;
            break;
          case 'table_role':
            if (v) {
              rule.table_role = v;
            }
            break;
          default:
            throw invalid(`rule: unknown key "${unescapeKey(k)}"`);
        }
      }
      rules.push(rule);
    }
    try {
      newFlatSchema(flatTreeRulesOf(rules));
    } catch (e) {
      throw invalid((e as Error).message);
    }
    if (rules.length) {
      tree.rules = rules;
    }
  }
  return tree;
}

/**
 * `flatTreeRulesOf` converts the rules of a YSON FlatTree into the rules
 * `yorkie.FlatTree` takes (`new FlatTree(root, { rules })`).
 */
export function flatTreeRulesOf(
  rules: Array<YSONFlatTreeRule> | undefined,
): Array<TreeNodeRule> | undefined {
  if (!rules || !rules.length) {
    return;
  }
  return rules.map((r) => {
    const out: TreeNodeRule = {
      nodeType: r.node_type,
      content: r.content,
      marks: r.marks,
      group: r.group,
    };
    if (r.table_role) {
      out.tableRole = r.table_role;
    }
    if (r.scoped) {
      out.scoped = true;
    }
    return out;
  });
}

/**
 * `postprocessTreeNode` processes a tree node object recursively.
 */
function postprocessTreeNode(node: any): YSONTreeNode {
  if (
    typeof node !== 'object' ||
    node === null ||
    typeof node.type !== 'string'
  ) {
    throw new YorkieError(Code.ErrInvalidArgument, 'invalid tree node format');
  }

  const result: YSONTreeNode = { type: node.type };

  // Text node
  if (node.type === 'text' && typeof node.value === 'string') {
    result.value = node.value;
    return result;
  }

  // Element node
  if (node.attrs && typeof node.attrs === 'object') {
    result.attrs = unescapeKeys(node.attrs);
  }

  if (Array.isArray(node.children)) {
    result.children = node.children.map((child: any) =>
      postprocessTreeNode(child),
    );
  }

  return result;
}

/**
 * `textToString` extracts plain text content from YSONText.
 *
 * @param text - YSONText object
 * @returns Plain text string
 *
 * @example
 * ```typescript
 * const text = { type: 'Text', nodes: [{val: 'H'}, {val: 'i'}] };
 * textToString(text); // "Hi"
 * ```
 */
export function textToString(text: YSONText): string {
  return text.nodes.map((node) => node.val).join('');
}

/**
 * `treeToXML` converts YSONTree to XML string representation.
 *
 * @param tree - YSONTree object
 * @returns XML string
 */
export function treeToXML(tree: YSONTree): string {
  return treeNodeToXML(tree.root);
}

/**
 * `treeNodeToXML` recursively converts a tree node to XML.
 */
function treeNodeToXML(node: YSONTreeNode): string {
  // Element node with attributes
  const attrs = node.attrs
    ? Object.entries(node.attrs)
        .map(([key, value]) => ` ${key}="${escapeXML(value)}"`)
        .join('')
    : '';

  // Text node with value
  if (node.type === 'text' && node.value !== undefined) {
    return `<${node.type}${attrs}>${escapeXML(node.value)}</${node.type}>`;
  }

  // Empty element node
  if (!node.children || node.children.length === 0) {
    return `<${node.type}${attrs} />`;
  }

  // Element node with children
  const children = node.children.map((child) => treeNodeToXML(child)).join('');
  return `<${node.type}${attrs}>${children}</${node.type}>`;
}

/**
 * `escapeXML` escapes special XML characters.
 */
function escapeXML(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
