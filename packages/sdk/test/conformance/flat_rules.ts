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
 * The view schemas the FlatTree runs of the tree space are made with, as
 * yorkie's test/conformance/space_flat_test.go has them: keep the two in
 * step.
 */
import type { FlatTreeRule } from '@yorkie-js/sdk/src/document/crdt/flat_rules';

/**
 * `rule` makes a rule of the given fields.
 */
function rule(
  nodeType: string,
  content = '',
  extra: Partial<FlatTreeRule> = {},
): FlatTreeRule {
  return { nodeType, content, marks: '', group: '', ...extra };
}

/**
 * `zeroRules` is the Zero editor's shape (content > paragraph > inline-text
 * > text, an atomic inline-image, tables of rows of cells of paragraphs).
 * With marked, inline-text also names a type no document has: it takes the
 * same, but is not text-only, so text markers are written.
 */
export function zeroRules(marked: boolean): Array<FlatTreeRule> {
  return [
    rule('content', '(paragraph | table)*'),
    rule('paragraph', '(inline-text | inline-image)*'),
    rule('inline-text', marked ? '(text never?)*' : 'text*'),
    rule('inline-image'),
    rule('table', 'table-row+', { tableRole: 'table' }),
    rule('table-row', 'table-cell+', { tableRole: 'row' }),
    rule('table-cell', 'paragraph+', { tableRole: 'cell' }),
  ];
}

/**
 * `spaceRules` is the view schema the flat runs are corrected with when no
 * context schema applies (SPACE_SCHEMA=zero and zero-marked pick the Zero
 * editor's). Only the rules the contexts need: every other type has no rule
 * and takes anything, as Tree does.
 */
export function spaceRules(
  schema = process.env.SPACE_SCHEMA ?? '',
): Array<FlatTreeRule> {
  switch (schema) {
    case 'zero':
      return zeroRules(false);
    case 'zero-marked':
      return zeroRules(true);
  }
  return [
    rule('ul', 'li+'),
    rule('li', '(p | ul)+'),
    rule('table', 'tr+', { tableRole: 'table' }),
    rule('tr', 'td+', { tableRole: 'row' }),
    rule('td', 'p+', { tableRole: 'cell' }),
    rule('img'),
    rule('i'),
    rule('b'),
  ];
}

/**
 * `plainRules` is the view schema of the contexts C1~C4 (the root takes
 * blocks only, so text typed between blocks gets a virtual paragraph).
 */
export function plainRules(): Array<FlatTreeRule> {
  return [
    rule('root', 'block*'),
    rule('p', '(text | span | img)*', { group: 'block' }),
    rule('h1', '(text | span | img)*', { group: 'block' }),
    rule('ul', 'li+', { group: 'block' }),
    rule('table', 'tr+', { group: 'block', tableRole: 'table' }),
    rule('span', 'text*'),
    rule('li', '(p | ul)+'),
    rule('tr', 'td+', { tableRole: 'row' }),
    rule('td', 'p+', { tableRole: 'cell' }),
    rule('img'),
    rule('text'),
  ];
}

/**
 * `flatRulesFor` is the view schema a flat run of a script uses: the
 * context's own for sets a and fz (SPACE_A_SCHEMA=loose keeps the
 * permissive one; C5 is the Zero editor's), the space schema otherwise.
 */
export function flatRulesFor(id: string): Array<FlatTreeRule> {
  if (
    (id.startsWith('a/') || id.startsWith('fz/')) &&
    process.env.SPACE_A_SCHEMA !== 'loose'
  ) {
    return id.split('/')[1] === 'C5' ? zeroRules(false) : plainRules();
  }
  return spaceRules();
}

/**
 * `spaceRulesOf` is the rules of a flat run of the script under the tree
 * space's settings: none with SPACE_SCHEMA=none, the space schema with
 * another SPACE_SCHEMA, the script's own otherwise.
 */
export function spaceRulesOf(id: string): Array<FlatTreeRule> | undefined {
  const schema = process.env.SPACE_SCHEMA ?? '';
  if (schema === 'none') {
    return;
  }
  return schema ? spaceRules(schema) : flatRulesFor(id);
}
