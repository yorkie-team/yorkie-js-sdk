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

/*
 * Packs sdk/react/prosemirror with pnpm (what CI publishes) and loads the
 * tarballs from a consumer outside the workspace: as ESM, CJS and mixed
 * modules in Node, bundled for Node by Vite SSR and esbuild, and as TypeScript
 * under NodeNext and bundler resolution (with skipLibCheck for existing
 * declaration errors). Widgets is browser-only (its entry extends
 * HTMLElement), so Node never imports it: the check is that the tarball ships
 * the entry, the hashed SDK chunk the entry imports and a self-contained
 * declaration file that types `<yorkie-comments>` under bundler resolution
 * with the DOM lib and no skipLibCheck. Build schema/sdk/react/prosemirror/
 * widgets first.
 *
 *   node scripts/verify-package-exports.mjs
 */
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const PACKAGES = ['schema', 'sdk', 'react', 'prosemirror', 'widgets'];
const fixture = join(root, 'scripts/fixtures/package-exports');
const run = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, stdio: 'inherit', encoding: 'utf8' });
const capture = (cmd, args, cwd) => {
  try {
    return execFileSync(cmd, args, { cwd, encoding: 'utf8' });
  } catch (e) {
    process.stdout.write(e.stdout ?? '');
    process.stderr.write(e.stderr ?? '');
    throw e;
  }
};

const tmp = mkdtempSync(join(tmpdir(), 'yorkie-exports-'));
const packs = join(tmp, 'packs');
const app = join(tmp, 'app');
mkdirSync(packs);
mkdirSync(app);

try {
  const tgz = Object.create(null);
  for (const name of PACKAGES) {
    run(
      'pnpm',
      ['--config.ignore-scripts=true', 'pack', '--pack-destination', packs],
      join(root, 'packages', name),
    );
  }
  for (const f of readdirSync(packs).filter((f) => f.endsWith('.tgz'))) {
    const m = f.match(
      /^yorkie-js-(schema|sdk|react|prosemirror|widgets)-[^/]+\.tgz$/,
    );
    if (!m) throw new Error(`Unexpected tarball name: ${f}`);
    if (tgz[m[1]]) throw new Error(`Duplicate tarball for ${m[1]}: ${f}`);
    tgz[m[1]] = join(packs, f);
  }
  for (const name of PACKAGES) {
    if (!tgz[name]) throw new Error(`No tarball was packed for ${name}`);
  }

  // Lock the tools and runtime peers first. Installing the local tarballs
  // reuses these exact dependencies; it cannot fetch a fallback CLI or mask
  // duplicate SDK installations with an override. It prefers the cache rather
  // than requiring it: `npm ci` caches tarballs, not the packuments npm reads
  // to check the tarballs' peer ranges, so `--offline` fails on a cold cache. The lockfile also
  // pins the sdk's own dependencies: when those change, regenerate it with
  // `npm install --package-lock-only` in the fixture directory.
  for (const name of ['package.json', 'package-lock.json']) {
    copyFileSync(join(fixture, name), join(app, name));
  }
  run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], app);
  run(
    'npm',
    [
      'install',
      '--prefer-offline',
      '--ignore-scripts',
      '--strict-peer-deps',
      '--no-audit',
      '--no-fund',
      ...PACKAGES.map((name) => tgz[name]),
    ],
    app,
  );
  const tool = (name, bin) => {
    const directory = join(app, 'node_modules', name);
    const pkg = JSON.parse(
      readFileSync(join(directory, 'package.json'), 'utf8'),
    );
    const entry = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin[bin];
    assert.equal(typeof entry, 'string', `${name} has no ${bin} binary`);
    const file = resolve(directory, entry);
    assert.ok(existsSync(file), `${name} binary is missing: ${file}`);
    return file;
  };
  const vite = tool('vite', 'vite');
  const esbuild = tool('esbuild', 'esbuild');
  const tsc = tool('typescript', 'tsc');
  const attw = tool('@arethetypeswrong/cli', 'attw');

  // A mismatched host SDK must be rejected, rather than silently repaired
  // by installing the React peer as a nested SDK. Reuse the real tarball with
  // only its version changed, and resolve against the locked consumer.
  const incompatible = join(tmp, 'incompatible');
  mkdirSync(incompatible);
  run('tar', ['-xzf', tgz.sdk, '-C', incompatible], tmp);
  const sdkManifestPath = join(incompatible, 'package/package.json');
  const incompatibleSdk = JSON.parse(readFileSync(sdkManifestPath, 'utf8'));
  incompatibleSdk.version = '999.0.0';
  writeFileSync(sdkManifestPath, JSON.stringify(incompatibleSdk));
  const incompatibleTarball = join(tmp, 'incompatible-sdk.tgz');
  run('tar', ['-czf', incompatibleTarball, 'package'], incompatible);
  const conflict = join(tmp, 'peer-conflict');
  mkdirSync(conflict);
  const conflictManifest = JSON.parse(
    readFileSync(join(app, 'package.json'), 'utf8'),
  );
  conflictManifest.dependencies['@yorkie-js/sdk'] =
    `file:${incompatibleTarball}`;
  delete conflictManifest.dependencies['@yorkie-js/prosemirror'];
  writeFileSync(
    join(conflict, 'package.json'),
    JSON.stringify(conflictManifest),
  );
  copyFileSync(
    join(app, 'package-lock.json'),
    join(conflict, 'package-lock.json'),
  );
  let peerError;
  try {
    execFileSync(
      'npm',
      [
        'install',
        '--package-lock-only',
        '--prefer-offline',
        '--ignore-scripts',
        '--strict-peer-deps',
        '--no-audit',
        '--no-fund',
      ],
      { cwd: conflict, encoding: 'utf8', stdio: 'pipe' },
    );
  } catch (error) {
    peerError = error.stderr;
  }
  // Name the SDK peer too: an unrelated resolution failure is also ERESOLVE.
  assert.match(
    peerError ?? '',
    /ERESOLVE[\s\S]*peer @yorkie-js\/sdk@"\d+\.\d+\.\d+" from @yorkie-js\/react/,
    'An incompatible host SDK must fail peer resolution',
  );

  const w = (f, s) => writeFileSync(join(app, f), s);
  // Runtime: ESM named imports and CJS require.
  w(
    'esm.mjs',
    `import yorkie, { Document, SyncMode } from '@yorkie-js/sdk';
import { YorkieProvider } from '@yorkie-js/react';
import { YorkieProseMirrorBinding } from '@yorkie-js/prosemirror';
import sdkPkg from '@yorkie-js/sdk/package.json' with { type: 'json' };
import { createRequire } from 'node:module';
for (const [n, v] of Object.entries({ Document, YorkieProvider, YorkieProseMirrorBinding }))
  if (typeof v !== 'function') throw new Error(n + ' missing in ESM');
if (typeof yorkie?.Client !== 'function') throw new Error('sdk default missing in ESM');
// The repro from #1519: a Node ESM default import used to lose SyncMode.
if (yorkie.SyncMode !== SyncMode) throw new Error('sdk default SyncMode missing in ESM');
if (!sdkPkg.version) throw new Error('package.json export missing');
// prosemirror's peers ship separate ESM and CJS builds, so a Node import of
// the binding must use their ESM builds: the copies the app itself imports.
const cjsPeers = Object.keys(createRequire(import.meta.url).cache).filter(f => /node_modules.prosemirror-/.test(f));
if (cjsPeers.length) throw new Error('prosemirror peers loaded as CJS: ' + cjsPeers.join(', '));
`,
  );
  w(
    'cjs.cjs',
    `const sdk = require('@yorkie-js/sdk');
const { Document } = sdk;
const { YorkieProvider } = require('@yorkie-js/react');
const { YorkieProseMirrorBinding } = require('@yorkie-js/prosemirror');
for (const [n, v] of Object.entries({ Document, YorkieProvider, YorkieProseMirrorBinding }))
  if (typeof v !== 'function') throw new Error(n + ' missing in CJS');
if (typeof sdk.default?.Client !== 'function') throw new Error('sdk default missing in CJS');
`,
  );
  // Both load orders must share implementations and the full public surface.
  w(
    'mixed.mjs',
    `import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { existsSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
// A default import must carry the same runtime exports as a namespace import.
// Before the exports map, the UMD was the only entry and Node, esbuild and
// webpack read the whole module.exports as the default, so a consumer that
// only has the default must not lose members (#1519). Packages without a
// default export (react, prosemirror) have nothing to check.
const assertDefaultParity = (label, api) => {
  const value = api.default;
  if (!value || typeof value !== 'object') return;
  const named = Object.keys(api).filter(k => k !== 'default' && k !== '__esModule');
  assert.deepEqual(named.filter(k => !(k in value)), [], label + ': the default export is missing named exports');
  assert.deepEqual(Object.keys(value).filter(k => !named.includes(k)), [], label + ': the default export has members no named export has');
  for (const key of named) assert.equal(value[key], api[key], label + ': default.' + key);
};
const packages = {};
for (const name of ['sdk', 'react', 'prosemirror']) {
  const id = '@yorkie-js/' + name;
  let esm, cjs;
  if (process.argv[2] === 'cjs-first') {
    cjs = require(id);
    esm = await import(id);
  } else {
    esm = await import(id);
    cjs = require(id);
  }
  const keys = Object.keys(esm).sort();
  assert.deepEqual(keys, Object.keys(cjs).filter(k => k !== '__esModule').sort());
  // prosemirror's Node import is its ES bundle (see esm.mjs), so only sdk and
  // react hand the same values to import and require.
  if (name !== 'prosemirror')
    for (const key of keys) assert.equal(esm[key], cjs[key], id + ':' + key);
  assertDefaultParity(id + ':esm', esm);
  assertDefaultParity(id + ':cjs', cjs);
  packages[name] = { esm, cjs };
}
// react re-exports SDK values, so it must hand out the SDK's own classes.
for (const format of ['esm', 'cjs'])
  for (const key of ['Text', 'Tree', 'Counter', 'SyncMode'])
    assert.equal(packages.react[format][key], packages.sdk[format][key], 'react:' + format + ':' + key);
// A peer must resolve the host's SDK without an override or nested copy.
const reactRequire = createRequire(require.resolve('@yorkie-js/react'));
assert.equal(realpathSync(reactRequire.resolve('@yorkie-js/sdk')), realpathSync(require.resolve('@yorkie-js/sdk')));
const reactPkg = require('@yorkie-js/react/package.json');
assert.equal(reactPkg.dependencies?.['@yorkie-js/sdk'], undefined);
assert.equal(reactPkg.unpkg, './dist/yorkie-js-react.js');
assert.equal(reactPkg.jsdelivr, reactPkg.unpkg);
assert.equal(reactPkg.exports['.'].unpkg, reactPkg.unpkg);
assert.equal(reactPkg.peerDependencies['@yorkie-js/sdk'], require('@yorkie-js/sdk/package.json').version);
// Every exported runtime/declaration path must exist in the installed tarball.
function checkTargets(target, directory) {
  if (typeof target === 'string') assert.ok(existsSync(resolve(directory, target)), target + ' is missing');
  else for (const value of Object.values(target)) checkTargets(value, directory);
}
for (const name of Object.keys(packages)) {
  const id = '@yorkie-js/' + name;
  checkTargets(require(id + '/package.json').exports, dirname(require.resolve(id + '/package.json')));
}
// prosemirror re-exports no SDK values, but its binding creates the Tree it
// stores in the app's Document. With a second SDK copy that Tree would be
// stored as a plain object, so check both entries build a real one.
const pmModels = { esm: await import('prosemirror-model'), cjs: require('prosemirror-model') };
const pmStates = { esm: await import('prosemirror-state'), cjs: require('prosemirror-state') };
for (const format of ['esm', 'cjs']) {
  const { Schema } = pmModels[format];
  const schema = new Schema({ nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'text*' }, text: {} } });
  const state = pmStates[format].EditorState.create({ doc: schema.node('doc', null, [schema.node('paragraph', null, [schema.text('hi')])]) });
  const view = { state, props: {}, editable: true, dom: { addEventListener() {}, removeEventListener() {} }, setProps(props) { Object.assign(this.props, props); }, updateState(next) { this.state = next; } };
  const doc = new packages.sdk[format].Document('prosemirror-' + format);
  new packages.prosemirror[format].YorkieProseMirrorBinding(view, doc, 'tree', { client: {} }).initialize();
  assert.equal(typeof doc.getRoot().tree?.toXML, 'function', 'prosemirror:' + format + ' stored a Tree from another SDK copy');
  assert.equal(doc.getRoot().tree.toXML(), '<doc><paragraph>hi</paragraph></doc>');
}
const { esm, cjs } = packages.sdk;
assert.equal(esm.default, cjs.default);
assert.equal(esm.default.Document, cjs.Document);
for (const [documentApi, valueApi] of [[esm, cjs], [cjs, esm]]) {
  const doc = new documentApi.Document('mixed');
  doc.update(root => {
    root.text = new valueApi.Text();
    root.text.edit(0, 0, 'hello');
    root.tree = new valueApi.Tree({ type: 'root', children: [] });
    root.tree.edit(0, 0, { type: 'text', value: 'hello' });
    root.counter = new valueApi.Counter(1);
    root.counter.increase(2);
  });
  assert.equal(doc.getRoot().text.toString(), 'hello');
  assert.equal(doc.getRoot().tree.toXML(), '<root>hello</root>');
  assert.equal(doc.getRoot().counter.getValue(), 3);
  assert.deepEqual(JSON.parse(doc.toJSON()).text, [{ val: 'hello' }]);
}
// The browser-facing ES bundles retain the same public exports.
for (const name of Object.keys(packages)) {
  const id = '@yorkie-js/' + name;
  const pkg = require(id + '/package.json');
  assert.equal(pkg.exports['.'].import.default, pkg.module);
  const browser = await import(pathToFileURL(resolve(dirname(require.resolve(id + '/package.json')), pkg.module)));
  assert.deepEqual(Object.keys(browser).sort(), Object.keys(packages[name].esm).sort());
  assertDefaultParity(id + ':browser', browser);
}
`,
  );
  // Node ESM declarations forward to CJS declarations to share class types.
  w(
    'types.mts',
    `import yorkie, { Document, Text, Tree, Counter, SyncMode } from '@yorkie-js/sdk';
import { YorkieProvider, Text as ReactText, Tree as ReactTree, Counter as ReactCounter } from '@yorkie-js/react';
import { YorkieProseMirrorBinding } from '@yorkie-js/prosemirror';
import sdk = require('@yorkie-js/sdk');
import react = require('@yorkie-js/react');
import prosemirror = require('@yorkie-js/prosemirror');
import { document, text } from './types.cjs';
export const mixedDocument: Document<{ text: Text }> = document;
export const mixedText: Text = text;
export const reactText: Text = new ReactText();
export const reactTree: Tree = new ReactTree();
export const reactCounter: Counter = new ReactCounter(1);
export const reverseDocument: sdk.Document<{ text: sdk.Text }> = new Document<{ text: Text }>('reverse');
export const defaultConstructor: typeof Document = yorkie.Document;
export const provider: typeof react.YorkieProvider = YorkieProvider;
// prosemirror's Node import is its ES bundle, so its ESM and CJS types are
// separate declarations: check that both resolve, not that they match.
export const bindings = [YorkieProseMirrorBinding, prosemirror.YorkieProseMirrorBinding];
// skipLibCheck turns an unresolved import in a published .d.ts into a type
// that accepts anything, so check prosemirror's SyncMode is the SDK's string
// enum: it takes SyncMode.Realtime and rejects a number.
type SyncModeOf<B extends abstract new (...args: any) => any> = NonNullable<ConstructorParameters<B>[3]>['syncMode'];
export const esmSyncMode: SyncModeOf<typeof YorkieProseMirrorBinding> = SyncMode.Realtime;
export const cjsSyncMode: SyncModeOf<typeof prosemirror.YorkieProseMirrorBinding> = SyncMode.Realtime;
// @ts-expect-error A resolved SyncMode rejects a number.
export const esmNotSyncMode: SyncModeOf<typeof YorkieProseMirrorBinding> = 0;
// @ts-expect-error A resolved SyncMode rejects a number.
export const cjsNotSyncMode: SyncModeOf<typeof prosemirror.YorkieProseMirrorBinding> = 0;
const doc = new Document<{ text: Text; tree: Tree; counter: Counter }>('types');
doc.update(root => {
  root.text = new sdk.Text();
  root.text.edit(0, 0, 'hello');
  root.tree = new sdk.Tree();
  root.tree.edit(0, 0, { type: 'text', value: 'hello' });
  root.counter = new sdk.Counter(1);
  root.counter.increase(2);
});
// @ts-expect-error Document keys must remain typed as strings.
new Document(123);
`,
  );
  w(
    'types.cts',
    `import sdk = require('@yorkie-js/sdk');
import react = require('@yorkie-js/react');
import prosemirror = require('@yorkie-js/prosemirror');
export const document = new sdk.Document<{ text: sdk.Text }>('cjs-types');
export const text = new sdk.Text();
export const used = [react.YorkieProvider, prosemirror.YorkieProseMirrorBinding];
document.update(root => {
  root.text = new sdk.Text();
  root.text.edit(0, 0, 'hello');
});
`,
  );
  w(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: {
        module: 'nodenext',
        moduleResolution: 'nodenext',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: ['node'],
      },
      files: ['types.mts', 'types.cts'],
    }),
  );
  // Bundlers resolve the `node` condition too, and Rollup reads a default
  // import of a module flagged __esModule differently from Node: the bundled
  // wrapper must still expose every export and the default.
  w(
    'bundle-entry.mjs',
    `import yorkie, { Document, Text, converter, setLogLevel } from '@yorkie-js/sdk';
import { YorkieProvider, Text as ReactText, Tree as ReactTree, Counter as ReactCounter, SyncMode as ReactSyncMode } from '@yorkie-js/react';
import { Tree, Counter, SyncMode } from '@yorkie-js/sdk';
import { YorkieProseMirrorBinding } from '@yorkie-js/prosemirror';
const found = { Document, setLogLevel, YorkieProvider, YorkieProseMirrorBinding, 'default.Client': yorkie?.Client };
for (const [n, v] of Object.entries(found))
  if (typeof v !== 'function') throw new Error(n + ' missing in the bundle');
if (typeof converter !== 'object' || converter === null) throw new Error('converter missing in the bundle');
if (yorkie.Document !== Document) throw new Error('default and named Document differ in the bundle');
// The default must carry the exports it carried before the exports map, not
// only the ones the source literal always listed (#1519).
if (yorkie.SyncMode !== SyncMode) throw new Error('default and named SyncMode differ in the bundle');
for (const [name, left, right] of [['Text', ReactText, Text], ['Tree', ReactTree, Tree], ['Counter', ReactCounter, Counter], ['SyncMode', ReactSyncMode, SyncMode]])
  if (left !== right) throw new Error('react and sdk ' + name + ' differ in the bundle');
`,
  );
  w(
    'vite.config.mjs',
    `export default {
  logLevel: 'error',
  ssr: { noExternal: true },
  build: {
    ssr: 'bundle-entry.mjs',
    outDir: 'vite-out',
    emptyOutDir: true,
    minify: false,
    rollupOptions: { output: { entryFileNames: '[name].mjs' } },
  },
};
`,
  );
  // Bundler resolution never sets `node`, so it reads the plain .d.mts twins.
  w(
    'types.bundler.ts',
    `import yorkie, { Document, Text, converter, SyncMode } from '@yorkie-js/sdk';
import { YorkieProvider } from '@yorkie-js/react';
import { YorkieProseMirrorBinding } from '@yorkie-js/prosemirror';
export const doc: Document<{ text: Text }> = new yorkie.Document<{ text: Text }>('bundler');
export const used = [converter, YorkieProvider, YorkieProseMirrorBinding];
// skipLibCheck turns an unresolved import in a published .d.ts into a type
// that accepts anything, so check prosemirror's SyncMode is the SDK's string
// enum: it takes SyncMode.Realtime and rejects a number.
type SyncModeOf<B extends abstract new (...args: any) => any> = NonNullable<ConstructorParameters<B>[3]>['syncMode'];
export const syncMode: SyncModeOf<typeof YorkieProseMirrorBinding> = SyncMode.Realtime;
// @ts-expect-error A resolved SyncMode rejects a number.
export const notSyncMode: SyncModeOf<typeof YorkieProseMirrorBinding> = 0;
`,
  );
  w(
    'tsconfig.bundler.json',
    JSON.stringify({
      compilerOptions: {
        module: 'esnext',
        moduleResolution: 'bundler',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: ['node'],
      },
      files: ['types.bundler.ts'],
    }),
  );

  // Widgets: the element type from the rolled-up declarations, with no
  // skipLibCheck, so an SDK import left in the .d.ts would fail here.
  w(
    'types.widgets.ts',
    `import { YorkieComments, deriveDocumentKey } from '@yorkie-js/widgets';
export const found: YorkieComments | null = document.querySelector('yorkie-comments');
export const made: YorkieComments = document.createElement('yorkie-comments');
export const key: string = deriveDocumentKey(location);
`,
  );
  w(
    'tsconfig.widgets.json',
    JSON.stringify({
      compilerOptions: {
        module: 'esnext',
        moduleResolution: 'bundler',
        lib: ['es2022', 'dom'],
        strict: true,
        noEmit: true,
        types: [],
      },
      files: ['types.widgets.ts'],
    }),
  );

  w(
    'umd.cjs',
    `const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { dirname, join } = require('node:path');
const vm = require('node:vm');
const { renderToString } = require('react-dom/server');
// A page gets React from its CDN build, which exposes no JSX runtime global.
const React = require('react');
const context = vm.createContext({
  React, console, setTimeout, clearTimeout, TextEncoder, TextDecoder, URL,
});
// The page loads the SDK UMD first; react's UMD uses the global it registers.
const sdkDirectory = dirname(require.resolve('@yorkie-js/sdk/package.json'));
vm.runInContext(readFileSync(join(sdkDirectory, 'dist/yorkie-js-sdk.js'), 'utf8'), context);
const sdk = context['yorkie-js-sdk'];
const reactDirectory = dirname(require.resolve('@yorkie-js/react/package.json'));
vm.runInContext(readFileSync(join(reactDirectory, 'dist/yorkie-js-react.js'), 'utf8'), context);
const react = context['yorkie-js-react'];
for (const name of ['Text', 'Tree', 'Counter', 'SyncMode'])
  assert.equal(react[name], sdk[name], 'react UMD and sdk UMD ' + name + ' differ');
assert.equal(typeof react.YorkieProvider, 'function');
assert.deepEqual(Object.keys(react).sort(), Object.keys(require('@yorkie-js/react')).sort());
const html = renderToString(React.createElement(react.YorkieProvider, { apiKey: 'key', rpcAddr: 'http://127.0.0.1:1' },
  React.createElement('p', null, 'child'), React.createElement('p', null, 'sibling')));
assert.equal(html, '<p>child</p><p>sibling</p>');
// ProseMirror's UMD reads the SDK from a YorkieSdk global (a pre-existing
// name the SDK UMD does not register), so a page aliases it.
context.YorkieSdk = sdk;
context.ProsemirrorModel = require('prosemirror-model');
context.ProsemirrorState = require('prosemirror-state');
context.ProsemirrorView = require('prosemirror-view');
context.ProsemirrorTransform = require('prosemirror-transform');
const pmDirectory = dirname(require.resolve('@yorkie-js/prosemirror/package.json'));
vm.runInContext(readFileSync(join(pmDirectory, 'dist/yorkie-js-prosemirror.js'), 'utf8'), context);
assert.equal(typeof context['yorkie-js-prosemirror'].YorkieProseMirrorBinding, 'function');
`,
  );

  run('node', ['esm.mjs'], app);
  run('node', ['cjs.cjs'], app);
  run('node', ['umd.cjs'], app);
  const cdnEntry = capture(
    process.execPath,
    [
      '--conditions=unpkg',
      '--input-type=module',
      '-e',
      "console.log(import.meta.resolve('@yorkie-js/react'))",
    ],
    app,
  ).trim();
  assert.ok(
    cdnEntry.endsWith('/dist/yorkie-js-react.js'),
    'UNPKG must resolve the legacy UMD entry',
  );
  run('node', ['mixed.mjs', 'esm-first'], app);
  run('node', ['mixed.mjs', 'cjs-first'], app);
  run(process.execPath, [vite, 'build'], app);
  run('node', ['vite-out/bundle-entry.mjs'], app);
  run(
    process.execPath,
    [
      esbuild,
      'bundle-entry.mjs',
      '--bundle',
      '--platform=node',
      '--format=esm',
      '--outfile=esbuild-out.mjs',
      '--log-level=warning',
    ],
    app,
  );
  run('node', ['esbuild-out.mjs'], app);
  run(
    process.execPath,
    [
      esbuild,
      'bundle-entry.mjs',
      '--bundle',
      '--platform=browser',
      '--format=esm',
      '--outfile=browser-out.mjs',
      '--log-level=warning',
    ],
    app,
  );
  run('node', ['browser-out.mjs'], app);
  run(process.execPath, [tsc, '-p', 'tsconfig.json'], app);
  const listed = capture(
    process.execPath,
    [tsc, '-p', 'tsconfig.bundler.json', '--listFiles'],
    app,
  ).split('\n');
  for (const name of ['sdk', 'react', 'prosemirror']) {
    const dts = `/node_modules/@yorkie-js/${name}/dist/yorkie-js-${name}.d.mts`;
    if (!listed.some((line) => line.endsWith(dts))) {
      throw new Error(`Bundler resolution did not load ${dts}`);
    }
  }

  const widgets = join(app, 'node_modules/@yorkie-js/widgets/dist');
  const entry = readFileSync(join(widgets, 'yorkie-js-widgets.js'), 'utf8');
  const chunks = entry.match(/import\("\.\/(sdk-[\w-]+\.js)"\)/);
  assert.ok(chunks, 'The widgets entry does not import its SDK chunk');
  assert.ok(
    existsSync(join(widgets, chunks[1])),
    `The widgets tarball is missing ${chunks[1]}`,
  );
  assert.ok(
    !/\bfrom\s*["']@yorkie-js\/sdk/.test(entry),
    'The widgets entry must not import the SDK eagerly',
  );
  run(process.execPath, [tsc, '-p', 'tsconfig.widgets.json'], app);

  // ATTW on the pnpm-made tarballs (its own --pack would use npm).
  for (const name of ['sdk', 'react', 'prosemirror']) {
    run(process.execPath, [attw, tgz[name], '--profile', 'node16'], app);
  }

  const pkg = JSON.parse(
    readFileSync(join(app, 'node_modules/@yorkie-js/sdk/package.json'), 'utf8'),
  );
  console.log(
    `OK: ${pkg.name}@${pkg.version} loads as ESM, CJS and mixed modules, bundled by Vite SSR and esbuild, with legacy UMD, NodeNext and bundler types (skipLibCheck) and ATTW on ${process.version}; widgets ships its SDK chunk and DOM-typed declarations`,
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
