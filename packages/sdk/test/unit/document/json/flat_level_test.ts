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

// A port of yorkie's test/conformance/flat_level_test.go (at the commit
// this port follows). The scripts run on the JS conformance runner
// (test/conformance/runner.ts), the port of yorkie's. yorkie also counts
// the materializations that left a level clash (json.FlatMaterializeHook);
// the JS SDK has no such hook, so those counts are not checked here.

import { describe, it, expect } from 'vitest';
import type { FlatTreeRule } from '@yorkie-js/sdk/src/document/crdt/flat_rules';
import {
  checksString,
  parseScript,
  runScript,
  setRunEngine,
  RunRecord,
} from '@yorkie-js/sdk/test/conformance/runner';
import {
  plainRules,
  zeroRules,
} from '@yorkie-js/sdk/test/conformance/flat_rules';

/**
 * `levelScript` runs a script on flat replicas corrected with the rules.
 */
function levelScript(rules: Array<FlatTreeRule>, raw: string): RunRecord {
  setRunEngine({ flat: true, rules });
  try {
    return runScript(parseScript(raw, 'script'));
  } finally {
    setRunEngine({ flat: false });
  }
}

/**
 * `why` describes a record that did not pass.
 */
function why(r: RunRecord): string {
  return `${r.error ?? ''} ${r.expects.join('; ')} ${checksString(r.checks)} ${r.xml.join(' | ')}`;
}

/**
 * `expectXML` is an expect step of the given views.
 */
const expectXML = (...xml: Array<string>) =>
  `{"op": "expect", "xml": ${JSON.stringify(xml)}}`;

// Go: TestFlatLevelBetween. Markers that make virtual nodes real where a
// real marker inside is at the node's level (a level clash with the view's
// levels): the new marker deepens what the node holds, and each goes where
// its own node starts.
describe('FlatLevelBetween', () => {
  it('text typed at the root, then styled and typed after', () => {
    // a3 C1 f-s: the styled virtual paragraph keeps its text
    const r = levelScript(
      plainRules(),
      `{"v": 2, "id": "level/root-text", "replicas": 1,
        "init": {"type": "root", "children": [
          {"type": "p", "children": [{"type": "text", "value": "ab"}]}]},
        "steps": [
          {"r": 0, "op": "edit", "from": 4, "to": 4, "text": "y"},
          {"r": 0, "op": "style", "from": 4, "to": 5, "attrs": {"k": "f0"}},
          {"r": 0, "op": "near", "find": "y", "do": "type", "text": "z"}]}`,
    );
    expect(r.result, why(r)).toBe('pass');
    expect(r.xml).toEqual(['<root><p>ab</p><p k="f0">yz</p></root>']);
  });

  it('each marker goes where its node starts', () => {
    // a3 C5 f-e instext-before-10~pastx-010: x's text marker and the one
    // left for "f" end up in one virtual paragraph, in two virtual
    // inline-texts. Enter after x makes both real; the inline-text's marker
    // goes before its own first token, so it does not take in the empty
    // inline-text before it.
    const r = levelScript(
      zeroRules(false),
      `{"v": 2, "id": "level/chain", "replicas": 2,
        "delivery": "exchange",
        "init": {"type": "content", "children": [
          {"type": "paragraph", "attributes": {"id": "p1"}, "children": [
            {"type": "inline-text", "children": [{"type": "text", "value": "ab"}]},
            {"type": "inline-text", "attributes": {"bold": "true"},
              "children": [{"type": "text", "value": "cd"}]}]},
          {"type": "paragraph", "attributes": {"id": "p2"}, "children": [
            {"type": "inline-text", "children": [{"type": "text", "value": "ef"}]}]}]},
        "steps": [
          {"r": 0, "op": "edit", "from": 11, "to": 11, "text": "x"},
          {"r": 1, "op": "edit", "from": 7, "to": 13, "contents": [
            {"type": "paragraph", "children": [
              {"type": "inline-text", "children": [{"type": "text", "value": "M"}]}]},
            {"type": "paragraph", "children": [
              {"type": "inline-text", "children": [{"type": "text", "value": "N"}]}]}]},
          {"op": "exchange"},
          {"r": 0, "op": "near", "find": "x", "do": "enter"},
          {"op": "exchange"}]}`,
    );
    expect(r.result, why(r)).toBe('pass');
    expect(r.xml).toHaveLength(2);
    expect(r.xml[0]).toContain(
      '<paragraph><inline-text></inline-text>' +
        '<inline-text>x</inline-text><inline-text>f</inline-text></paragraph>',
    );
    expect(r.xml[1]).toBe(r.xml[0]);
  });
});

// Go: TestFlatLevelSameNode. Replicas that make the same virtual node real
// concurrently, from views that differ. A new marker's level in the tree is
// the view's level of its node, counted from the real parent outside the
// markers of its anchor, so the markers are one node however the rest of
// the views differ and in whichever order their runs land.
describe('FlatLevelSameNode', () => {
  const pInit = `{"type": "root", "children": [
    {"type": "p", "children": [{"type": "text", "value": "ab"}]}]}`;
  const liInit = `{"type": "root", "children": [
    {"type": "li", "children": [{"type": "p", "children": [{"type": "text", "value": "x"}]}]}]}`;

  it('both style the paragraph of text typed at the root', () => {
    const r = levelScript(
      plainRules(),
      `{"v": 2, "id": "level/same-style", "replicas": 2,
        "delivery": "exchange", "init": ${pInit},
        "steps": [
          {"r": 0, "op": "edit", "from": 4, "to": 4, "text": "y"},
          {"op": "exchange"},
          {"r": 0, "op": "style", "from": 4, "to": 5, "attrs": {"k": "f0"}},
          {"r": 1, "op": "style", "from": 4, "to": 5, "attrs": {"m": "f1"}},
          {"op": "exchange"}]}`,
    );
    expect(r.result, why(r)).toBe('pass');
    expect(r.xml[0]).toBe('<root><p>ab</p><p k="f0" m="f1">y</p></root>');
  });

  it('one styles, one puts an image in its text', () => {
    const r = levelScript(
      plainRules(),
      `{"v": 2, "id": "level/same-img", "replicas": 2,
        "delivery": "exchange", "init": ${pInit},
        "steps": [
          {"r": 0, "op": "edit", "from": 4, "to": 4, "text": "yz"},
          {"op": "exchange"},
          {"r": 0, "op": "style", "from": 4, "to": 5, "attrs": {"k": "f0"}},
          {"r": 1, "op": "edit", "from": 6, "to": 6, "contents": [{"type": "img"}]},
          {"op": "exchange"}]}`,
    );
    expect(r.result, why(r)).toBe('pass');
    expect(r.xml[0]).toBe('<root><p>ab</p><p k="f0">y<img></img>z</p></root>');
  });

  it('one has seen text typed before the paragraph', () => {
    const r = levelScript(
      plainRules(),
      `{"v": 2, "id": "level/same-before", "replicas": 3,
        "init": ${pInit},
        "steps": [
          {"r": 0, "op": "edit", "from": 4, "to": 4, "text": "y"},
          {"r": 1, "op": "sync"}, {"r": 2, "op": "sync"},
          {"r": 2, "op": "edit", "from": 4, "to": 4, "text": "w"},
          {"r": 1, "op": "sync"},
          {"r": 0, "op": "style", "from": 4, "to": 5, "attrs": {"k": "f0"}},
          {"r": 1, "op": "style", "from": 7, "to": 8, "attrs": {"m": "f1"}}]}`,
    );
    expect(r.result, why(r)).toBe('pass');
    expect(r.xml[0]).toBe(
      '<root><p>ab</p><p>w</p><p k="f0" m="f1">y</p></root>',
    );
  });

  it('one has seen the paragraph made real by a third', () => {
    const r = levelScript(
      plainRules(),
      `{"v": 2, "id": "level/same-third", "replicas": 3,
        "init": ${pInit},
        "steps": [
          {"r": 0, "op": "edit", "from": 4, "to": 4, "text": "yz"},
          {"r": 1, "op": "sync"}, {"r": 2, "op": "sync"},
          {"r": 2, "op": "edit", "from": 6, "to": 6, "contents": [{"type": "img"}]},
          {"r": 1, "op": "sync"},
          {"r": 0, "op": "style", "from": 4, "to": 5, "attrs": {"k": "f0"}},
          {"r": 1, "op": "style", "from": 4, "to": 5, "attrs": {"m": "f1"}}]}`,
    );
    expect(r.result, why(r)).toBe('pass');
    expect(r.xml[0]).toBe(
      '<root><p>ab</p><p k="f0" m="f1">y<img></img>z</p></root>',
    );
  });

  it('one styles the list, one the paragraph after it', () => {
    const r = levelScript(
      plainRules(),
      `{"v": 2, "id": "level/same-list", "replicas": 2,
        "delivery": "exchange", "init": ${liInit},
        "steps": [
          {"r": 0, "op": "edit", "from": 7, "to": 7, "text": "y"},
          {"op": "exchange"},
          {"r": 0, "op": "style", "from": 7, "to": 8, "attrs": {"k": "f0"}},
          {"r": 1, "op": "style", "from": 0, "to": 1, "attrs": {"m": "f1"}},
          {"op": "exchange"}]}`,
    );
    expect(r.result, why(r)).toBe('pass');
    expect(r.xml[0]).toBe(
      '<root><ul m="f1"><li><p>x</p></li></ul><p k="f0">y</p></root>',
    );
  });

  it('one has made the list before the paragraph real', () => {
    // Making the list real must not take the paragraph after it in on that
    // replica only, or its marker for the paragraph goes under the list and
    // is another node than the other's.
    const r = levelScript(
      plainRules(),
      `{"v": 2, "id": "level/same-list-seen", "replicas": 2,
        "delivery": "exchange", "init": ${liInit},
        "steps": [
          {"r": 0, "op": "edit", "from": 7, "to": 7, "text": "y"},
          {"op": "exchange"},
          {"r": 0, "op": "style", "from": 0, "to": 1, "attrs": {"m": "f1"}},
          ${expectXML(
            '<root><ul m="f1"><li><p>x</p></li></ul><p>y</p></root>',
            '<root><ul><li><p>x</p></li></ul><p>y</p></root>',
          )},
          {"r": 0, "op": "style", "from": 7, "to": 8, "attrs": {"k": "f0"}},
          {"r": 1, "op": "style", "from": 7, "to": 8, "attrs": {"n": "f2"}},
          {"op": "exchange"}]}`,
    );
    expect(r.result, why(r)).toBe('pass');
    expect(r.xml[0]).toBe(
      '<root><ul m="f1"><li><p>x</p></li></ul><p k="f0" n="f2">y</p></root>',
    );
  });

  it('an inline-text made real with its paragraph or alone', () => {
    // r0 makes the inline-text real together with its virtual paragraph, r1
    // makes the paragraph real first and the inline-text after. Each marker
    // carries the first token of its own node, so both inline-text markers
    // are one node.
    const r = levelScript(
      zeroRules(false),
      `{"v": 2, "id": "level/same-chain", "replicas": 2,
        "delivery": "exchange",
        "init": {"type": "content", "children": [
          {"type": "paragraph", "attributes": {"id": "p1"}, "children": [
            {"type": "inline-text", "children": [{"type": "text", "value": "ab"}]},
            {"type": "inline-text", "attributes": {"bold": "true"},
              "children": [{"type": "text", "value": "cd"}]}]},
          {"type": "paragraph", "attributes": {"id": "p2"}, "children": [
            {"type": "inline-text", "children": [{"type": "text", "value": "ef"}]}]}]},
        "steps": [
          {"r": 0, "op": "edit", "from": 11, "to": 11, "text": "x"},
          {"r": 1, "op": "edit", "from": 7, "to": 13, "contents": [
            {"type": "paragraph", "children": [
              {"type": "inline-text", "children": [{"type": "text", "value": "M"}]}]},
            {"type": "paragraph", "children": [
              {"type": "inline-text", "children": [{"type": "text", "value": "N"}]}]}]},
          {"op": "exchange"},
          {"r": 0, "op": "style", "from": 22, "to": 23, "attrs": {"k": "f0"}},
          {"r": 1, "op": "style", "from": 19, "to": 20, "attrs": {"m": "f1"}},
          {"r": 1, "op": "style", "from": 22, "to": 23, "attrs": {"n": "f2"}},
          {"op": "exchange"}]}`,
    );
    expect(r.result, why(r)).toBe('pass');
    expect(r.xml[0]).toContain(
      '<paragraph m="f1"><inline-text></inline-text>' +
        '<inline-text k="f0" n="f2">xf</inline-text></paragraph>',
    );
  });
});

// Go: TestFlatLevelFollowers. The siblings after a node made real start
// with a marker at the level of its first marker, which closed the virtual
// node. The new marker is at the virtual node's level and the deepening
// ends with the node, so they close it too.
describe('FlatLevelFollowers', () => {
  const pInit = `{"type": "root", "children": [
    {"type": "p", "children": [{"type": "text", "value": "ab"}]}]}`;

  it('two runs of text typed at the root, the first styled', () => {
    const r = levelScript(
      plainRules(),
      `{"v": 2, "id": "level/follow-root", "replicas": 1,
        "init": ${pInit},
        "steps": [
          {"r": 0, "op": "edit", "from": 4, "to": 4, "text": "y"},
          {"r": 0, "op": "edit", "from": 7, "to": 7, "text": "z"},
          {"r": 0, "op": "edit", "from": 10, "to": 10, "text": "w"},
          ${expectXML('<root><p>ab</p><p>y</p><p>z</p><p>w</p></root>')},
          {"r": 0, "op": "style", "from": 4, "to": 5, "attrs": {"k": "f0"}},
          {"r": 0, "op": "snapshot"}]}`,
    );
    expect(r.result, why(r)).toBe('pass');
    expect(r.xml).toEqual([
      '<root><p>ab</p><p k="f0">y</p><p>z</p><p>w</p></root>',
    ]);
  });

  it('two inline-texts typed at one place, the first styled', () => {
    // a3 C5 f-s instext-before-0~instext-before-0 (a smaller document)
    const view = (attr: string) =>
      `<content><paragraph><inline-text${attr}>y</inline-text></paragraph>` +
      '<paragraph><inline-text>x</inline-text></paragraph>' +
      '<paragraph id="p1"><inline-text>ab</inline-text></paragraph></content>';
    const r = levelScript(
      zeroRules(false),
      `{"v": 2, "id": "level/follow-inline", "replicas": 2,
        "delivery": "exchange",
        "init": {"type": "content", "children": [
          {"type": "paragraph", "attributes": {"id": "p1"}, "children": [
            {"type": "inline-text", "children": [{"type": "text", "value": "ab"}]}]}]},
        "steps": [
          {"r": 0, "op": "edit", "from": 0, "to": 0, "text": "x"},
          {"r": 1, "op": "edit", "from": 0, "to": 0, "text": "y"},
          {"op": "exchange"},
          ${expectXML(view(''), view(''))},
          {"r": 0, "op": "near", "find": "y", "do": "style", "attrs": {"k": "f0"}},
          {"op": "exchange"}]}`,
    );
    expect(r.result, why(r)).toBe('pass');
    expect(r.xml[0]).toBe(view(' k="f0"'));
  });

  it('a list after the styled paragraph is not taken in', () => {
    // a3 C3 f-s enter2-0100@end~instext-before-1: the paragraph does not
    // take the list's item, so the list closes it as before and stays
    // virtual, and the paragraph after the list stays out of it.
    const r = levelScript(
      plainRules(),
      `{"v": 2, "id": "level/follow-list", "replicas": 2,
        "delivery": "exchange",
        "init": {"type": "root", "children": [
          {"type": "ul", "children": [
            {"type": "li", "children": [{"type": "p", "children": [{"type": "text", "value": "ab"}]}]},
            {"type": "li", "children": [{"type": "p", "children": [{"type": "text", "value": "cd"}]}]}]},
          {"type": "p", "children": [{"type": "text", "value": "ef"}]}]},
        "steps": [
          {"r": 0, "op": "edit", "from": 11, "to": 11, "split": 2},
          {"r": 1, "op": "edit", "from": 14, "to": 14, "text": "y"},
          {"op": "exchange"},
          {"r": 0, "op": "near", "find": "y", "do": "style", "attrs": {"k": "f0"}},
          {"op": "exchange"}]}`,
    );
    expect(r.result, why(r)).toBe('pass');
    expect(r.xml[0]).toBe(
      '<root><ul><li><p>ab</p></li><li><p>cd</p></li></ul>' +
        '<p k="f0">y</p><ul><li><p></p></li></ul><p>ef</p></root>',
    );
  });

  it('text typed after the styled paragraph', () => {
    // z's text marker is at the root's child level, which closes the styled
    // paragraph (at that level too), so z gets a paragraph of its own.
    const r = levelScript(
      plainRules(),
      `{"v": 2, "id": "level/follow-typed", "replicas": 2,
        "delivery": "exchange", "init": ${pInit},
        "steps": [
          {"r": 0, "op": "edit", "from": 4, "to": 4, "text": "y"},
          {"r": 0, "op": "style", "from": 4, "to": 5, "attrs": {"k": "f0"}},
          {"r": 0, "op": "edit", "from": 7, "to": 7, "text": "z"},
          {"op": "exchange"}]}`,
    );
    expect(r.result, why(r)).toBe('pass');
    expect(r.xml[0]).toBe('<root><p>ab</p><p k="f0">y</p><p>z</p></root>');
  });

  it('text typed after the paragraph while another styles it', () => {
    // The same with the typing concurrent: z goes in after the end of the
    // extent the new paragraph deepens, so it is not deepened and closes
    // the paragraph on both replicas.
    const r = levelScript(
      plainRules(),
      `{"v": 2, "id": "level/follow-concurrent", "replicas": 2,
        "delivery": "exchange", "init": ${pInit},
        "steps": [
          {"r": 0, "op": "edit", "from": 4, "to": 4, "text": "y"},
          {"op": "exchange"},
          {"r": 0, "op": "style", "from": 4, "to": 5, "attrs": {"k": "f0"}},
          {"r": 1, "op": "edit", "from": 7, "to": 7, "text": "z"},
          {"op": "exchange"}]}`,
    );
    expect(r.result, why(r)).toBe('pass');
    expect(r.xml[0]).toBe('<root><p>ab</p><p k="f0">y</p><p>z</p></root>');
  });
});
