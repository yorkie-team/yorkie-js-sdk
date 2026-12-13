#!/usr/bin/env node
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
 * Before → After captures for a pull request that changes the devtools panel.
 *
 *   shoot    Bundle the panel of a checkout with a mocked `chrome`, run a
 *            scripted document beside it and save a PNG. Shoot "before" with
 *            `--root` at a `main` worktree and "after" on the branch.
 *   compose  Put each before/after pair in one PNG.
 *   publish  Push the composed PNGs to an `assets/pr-<n>` branch (never the
 *            PR branch) and print the Markdown to paste into the PR body.
 *
 * Run the commands from the repo root; relative paths resolve from there.
 * `--root` and `--steps` run code from the checkout or module they name;
 * point them only at checkouts you trust.
 *
 *   node scripts/capture-before-after/index.mjs shoot --root ../main \
 *     --scenario full --out .captures/before/full.png
 *   node scripts/capture-before-after/index.mjs shoot \
 *     --scenario full --out .captures/after/full.png
 *   node scripts/capture-before-after/index.mjs compose \
 *     --out .captures/pr --pair "Full|.captures/before/full.png|.captures/after/full.png"
 *   node scripts/capture-before-after/index.mjs publish --pr 1600 --dir .captures/pr \
 *     [--remote upstream] [--dry-run]
 *
 * `publish` pushes to `--remote` (default `origin`), and the Markdown links
 * that remote's GitHub repo. A fork contributor's images therefore live in
 * the fork's `assets/pr-<n>`; a maintainer can pass the main repo's remote.
 * `--dry-run` skips the push but still writes the blobs, trees and commit as
 * loose objects in this repo's `.git` (`git gc` prunes them later).
 *
 * The panel has no URL: it needs the extension APIs. `shoot` esbuild-bundles
 * `packages/devtools/src/devtools/panel/index.tsx` of `--root` (default: this
 * checkout), a fake `chrome` (`mock-chrome.ts` next to this file, whose
 * port relays `window.postMessage` like `src/content.ts`) and the scenario
 * page, serves them on an ephemeral localhost port and opens the page. The
 * scenario imports `@yorkie-js/sdk` from `--root` too, so before and after
 * each run their own SDK. Scenarios come from this checkout:
 *
 *   full              One of each CRDT type, local changes, two peers.
 *   empty             The SDK loaded, no document with devtools enabled.
 *   replay-error      A bogus remote change in the full sync; replay throws.
 *   version-mismatch  `doc::available` carries an `sdkVersion` one minor
 *                     above the extension's (`packages/devtools/package.json`),
 *                     the case the panel shows a notice for.
 *   data-loss         A rejected write and dropped local changes, then a
 *                     `synced` that would otherwise sit on top of them.
 *   document-large    A 300-key object, a 12-deep Tree, a ~200 KB Text and a
 *                     5,000-node Tree; `window.__docLarge.edit(k)` edits one.
 *   history-tail      700 changes; `window.__history.append(n, ms)` appends
 *                     more while the panel follows the tail.
 *
 * Viewport: `--width`/`--height`, default 1280×800 at 1x (`--scale`).
 * Presets for the usual docking: docked-bottom 1280×320, docked-side 420×900.
 * `--theme light|dark` emulates the color scheme and sets
 * `chrome.devtools.panels.themeName`. `--wait` ms (default 1500) lets the
 * replay settle. `--steps` names a module whose default export
 * `async (page) => {}` runs after that: click a tree node or a history mark.
 * Page errors print to stderr; replay-error expects some.
 *
 * Playwright is not a dependency of this repo. `shoot` and `compose` load
 * `playwright` or `playwright-core` from this checkout, else from
 * `PLAYWRIGHT_MODULE` (a package directory), else from the global npm root
 * (`npm i -g playwright && npx playwright install chromium`). To use another
 * Chromium build, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to its executable.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { URL, fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
const toolDir = path.join(repoRoot, 'scripts', 'capture-before-after');
const panelDir = 'packages/devtools/src/devtools/panel';

/** The flags each command reads; anything else is a typo worth an error. */
const flags = {
  shoot: [
    'out',
    'root',
    'scenario',
    'width',
    'height',
    'scale',
    'theme',
    'wait',
    'steps',
  ],
  compose: ['out', 'pair'],
  publish: ['pr', 'dir', 'remote', 'dry-run'],
};

function parseArgs(command, argv) {
  const args = { pair: [] };
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) {
      throw new Error(`${command}: expected a --flag, got ${argv[i]}`);
    }
    const key = argv[i].slice(2);
    if (!flags[command].includes(key)) {
      throw new Error(
        `${command}: unknown flag --${key}; one of ` +
          flags[command].map((f) => `--${f}`).join(', '),
      );
    }
    const next = argv[i + 1];
    // A bare flag (`--dry-run`) is `true`; anything else takes the next word.
    const value = next === undefined || next.startsWith('--') ? true : next;
    if (value !== true) i++;
    if (key === 'pair') args.pair.push(value);
    else args[key] = value;
  }
  return args;
}

/** The first of `names` that `require` can load. */
function tryRequire(require, names) {
  for (const name of names) {
    try {
      return require(name);
    } catch (err) {
      if (err.code !== 'MODULE_NOT_FOUND') throw err;
    }
  }
  return undefined;
}

function loadPlaywright() {
  const names = ['playwright', 'playwright-core'];
  const fromRepo = tryRequire(
    createRequire(path.join(repoRoot, 'package.json')),
    names,
  );
  if (fromRepo) return fromRepo;
  const dir = process.env.PLAYWRIGHT_MODULE;
  if (dir) return createRequire(import.meta.url)(path.resolve(dir));
  let globalRoot;
  try {
    globalRoot = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' });
  } catch {
    // No npm on PATH: fall through to the error below.
  }
  const fromGlobal =
    globalRoot &&
    tryRequire(createRequire(path.join(globalRoot.trim(), 'x.js')), names);
  if (fromGlobal) return fromGlobal;
  throw new Error(
    'Playwright not found. It is not a dependency of this repo: install it ' +
      'once with `npm i -g playwright && npx playwright install chromium`, or ' +
      'set PLAYWRIGHT_MODULE to a playwright or playwright-core package dir.',
  );
}

async function launch() {
  const { chromium } = loadPlaywright();
  const executablePath =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined;
  try {
    return await chromium.launch({ executablePath });
  } catch (err) {
    throw new Error(
      `${err.message}\nInstall Chromium with \`npx playwright install chromium\`, ` +
        'or set PLAYWRIGHT_CHROMIUM_EXECUTABLE to a Chromium executable.',
    );
  }
}

/**
 * esbuild of this checkout. It is not a direct dependency; Vite, which the
 * SDK builds with, brings it.
 */
function loadEsbuild() {
  const viaVite = () =>
    createRequire(
      createRequire(path.join(repoRoot, 'packages/sdk/package.json')).resolve(
        'vite/package.json',
      ),
    )('esbuild');
  try {
    return createRequire(path.join(repoRoot, 'package.json'))('esbuild');
  } catch {
    try {
      return viaVite();
    } catch (err) {
      throw new Error(`esbuild not found through vite; run pnpm i\n${err}`);
    }
  }
}

/** Bundle the panel, the mock and the scenario of `root` into memory. */
async function bundle(root, scenarioFile) {
  const esbuild = loadEsbuild();
  const common = {
    bundle: true,
    write: false,
    format: 'iife',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    loader: { '.png': 'dataurl' },
    logLevel: 'warning',
  };
  const build = async (entry, extra = {}) => {
    const result = await esbuild.build({
      ...common,
      ...extra,
      entryPoints: [entry],
    });
    return result.outputFiles[0].text;
  };
  return {
    'panel.js': await build(path.join(root, panelDir, 'index.tsx')),
    'mock-chrome.js': await build(path.join(toolDir, 'mock-chrome.ts')),
    'scenario.js': await build(scenarioFile, {
      // The scenario lives in this checkout but runs the SDK of `root`.
      alias: {
        // A directory, so `@yorkie-js/sdk/src/*` inside the SDK maps too.
        '@yorkie-js/sdk': path.join(root, 'packages/sdk'),
      },
    }),
  };
}

function serve(files) {
  const types = { '.html': 'text/html', '.js': 'text/javascript' };
  const server = http.createServer((req, res) => {
    const name = new URL(req.url, 'http://x').pathname.slice(1) || 'index.html';
    if (!(name in files)) {
      res.writeHead(404).end();
      return;
    }
    const type = types[path.extname(name)] || 'text/css';
    res.writeHead(200, { 'content-type': `${type}; charset=utf-8` });
    res.end(files[name]);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function shoot(args) {
  if (typeof args.out !== 'string') throw new Error('shoot needs --out');
  const root = path.resolve(
    typeof args.root === 'string' ? args.root : repoRoot,
  );
  const scenario = typeof args.scenario === 'string' ? args.scenario : 'full';
  const scenarioFile = path.join(toolDir, 'scenarios', `${scenario}.ts`);
  // A scenario is a file name, so a path or `..` must not reach `path.join`.
  if (!/^[a-z0-9-]+$/.test(scenario) || !fs.existsSync(scenarioFile)) {
    const known = fs
      .readdirSync(path.join(toolDir, 'scenarios'))
      .map((f) => f.replace(/\.ts$/, ''));
    throw new Error(
      `unknown --scenario ${scenario}; one of ${known.join(', ')}`,
    );
  }
  const size = (key, fallback) => {
    const value = Number(args[key] ?? fallback);
    // A bare `--width` parses as `true`, which Number() turns into 1.
    if (!Number.isInteger(value) || value < 100) {
      throw new Error(`--${key} needs a pixel size, got ${args[key]}`);
    }
    return value;
  };
  const width = size('width', 1280);
  const height = size('height', 800);
  const scale = Number(args.scale ?? 1);
  if (!(scale >= 1 && scale <= 4)) {
    throw new Error(
      `--scale needs a pixel ratio from 1 to 4, got ${args.scale}`,
    );
  }
  const theme = args.theme ?? 'light';
  if (theme !== 'light' && theme !== 'dark') {
    throw new Error(`--theme needs light or dark, got ${theme}`);
  }
  const wait = Number(args.wait ?? 1500);
  if (!Number.isInteger(wait) || wait < 0) {
    throw new Error(`--wait needs milliseconds, got ${args.wait}`);
  }

  const { version: extensionVersion } = JSON.parse(
    fs.readFileSync(path.join(root, 'packages/devtools/package.json'), 'utf8'),
  );
  const files = await bundle(root, scenarioFile);
  // NOTE(hackerwins): The stylesheets load in the order the real panel page
  // links them, read from `--root`'s own `index.html`, so a rule that depends
  // on the cascade renders here as it does in the extension.
  const css = [
    ...fs
      .readFileSync(path.join(root, panelDir, 'index.html'), 'utf8')
      .matchAll(/<link[^>]*href="\.\/([^"]+\.css)"/g),
  ].map((m) => m[1]);
  for (const f of css) {
    files[f] = fs.readFileSync(path.join(root, panelDir, f));
  }
  // Mock first: the panel reads `chrome` as it loads. The scenario registers
  // its relay rewrites before the panel connects.
  const config = JSON.stringify({ theme, extensionVersion });
  files['index.html'] = `<!doctype html>
<html><head><meta charset="utf-8"><title>Yorkie Devtools</title>
${css.map((f) => `<link href="./${f}" rel="stylesheet">`).join('\n')}
</head><body><div id="root"></div>
<script>window.__capture = ${config};</script>
<script src="./mock-chrome.js"></script>
<script src="./scenario.js"></script>
<script src="./panel.js"></script>
</body></html>`;

  // Launch first: a browser that fails to start leaves no server running.
  const browser = await launch();
  let server;
  try {
    server = await serve(files);
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: scale,
      colorScheme: theme,
    });
    const page = await context.newPage();
    page.on('pageerror', (err) => console.error(`page error: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.error(`console: ${msg.text()}`);
    });
    const { port } = server.address();
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
    await page.waitForTimeout(wait);
    if (typeof args.steps === 'string') {
      const steps = await import(pathToFileURL(path.resolve(args.steps)).href);
      await steps.default(page);
      await page.waitForTimeout(500);
    }
    fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
    await page.screenshot({ path: args.out });
    const from = path.relative(repoRoot, root) || '.';
    console.log(
      `wrote ${args.out} (${scenario}, ${width}×${height} @${scale}x, ${theme}, root ${from})`,
    );
  } finally {
    await browser.close();
    server?.close();
  }
}

/** Width and height from the PNG header. */
function pngSize(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('latin1', 1, 4) !== 'PNG') {
    throw new Error(`${file} is not a PNG`);
  }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

async function compose(args) {
  if (typeof args.out !== 'string' || args.pair.length === 0) {
    throw new Error(
      'compose needs --out and at least one --pair "Title|before|after"',
    );
  }
  fs.mkdirSync(args.out, { recursive: true });
  const browser = await launch();
  try {
    for (const [index, spec] of args.pair.entries()) {
      const [title, before, after] = spec.split('|');
      if (!title || !before || !after) {
        throw new Error(`--pair needs "Title|before|after", got ${spec}`);
      }
      const { width, height } = pngSize(before);
      // A docked-side shot (taller than wide) sits beside its pair; a
      // docked-bottom or window shot stacks, Before above After, so it stays
      // readable at the width of a PR body.
      const portrait = height > width;
      const cell = portrait ? width : Math.min(width, 1280);
      const page = await browser.newPage({
        viewport: { width: 400, height: 100 },
      });
      const dataUrl = (f) =>
        `data:image/png;base64,${fs.readFileSync(f).toString('base64')}`;
      const frame = (label, file, color) => `
        <figure style="margin:0;width:${cell}px">
          <figcaption style="color:${color};padding:0 0 6px">${label}</figcaption>
          <img src="${dataUrl(file)}" style="width:${cell}px;display:block;border:1px solid #d4d4d8">
        </figure>`;
      await page.setContent(`
        <body style="margin:0;font:600 15px system-ui;background:#f4f4f5">
          <div style="display:inline-flex;flex-direction:${portrait ? 'row' : 'column'};gap:12px;padding:12px">
            ${frame('Before', before, '#b91c1c')}${frame('After', after, '#15803d')}
          </div>
        </body>`);
      const slug = title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      const out = path.join(
        args.out,
        `${String(index + 1).padStart(2, '0')}-${slug}.png`,
      );
      await page.locator('body > div').screenshot({ path: out });
      fs.writeFileSync(`${out}.title`, title);
      await page.close();
      console.log(`wrote ${out}`);
    }
  } finally {
    await browser.close();
  }
}

/** Escape a title for the heading and the `alt` attribute of the Markdown. */
const escapeHtml = (text) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

function publish(args) {
  if (!/^\d+$/.test(String(args.pr)) || typeof args.dir !== 'string') {
    throw new Error('publish needs --pr <number> and --dir');
  }
  const git = (...a) =>
    execFileSync('git', a, { cwd: repoRoot, encoding: 'utf8' }).trim();
  const remote = typeof args.remote === 'string' ? args.remote : 'origin';
  const ref = `assets/pr-${args.pr}`;
  // Check the remote before writing or pushing anything: a non-GitHub URL
  // would push the branch and then print links that lead nowhere.
  const url = git('remote', 'get-url', remote);
  const slug = url.replace(/^.*github\.com[:/]/, '').replace(/\.git$/, '');
  if (!/^[\w.-]+\/[\w.-]+$/.test(slug)) {
    throw new Error(`remote ${remote} is not a GitHub repo: ${url}`);
  }
  const files = fs
    .readdirSync(args.dir)
    .filter((f) => f.endsWith('.png'))
    .sort();
  if (files.length === 0) throw new Error(`no PNGs in ${args.dir}`);
  // Built with plumbing so nothing is checked out: an orphan commit holding
  // only `pr-<n>/*.png`, pushed to its own branch. The PR branch stays free
  // of binaries; the PR body links into this branch, so it outlives the merge.
  const entries = files
    .map(
      (f) =>
        `100644 blob ${git('hash-object', '-w', path.resolve(args.dir, f))}\t${f}`,
    )
    .join('\n');
  const mktree = (input) =>
    execFileSync('git', ['mktree'], {
      cwd: repoRoot,
      input,
      encoding: 'utf8',
    }).trim();
  const tree = mktree(`040000 tree ${mktree(`${entries}\n`)}\tpr-${args.pr}\n`);
  const commit = git(
    'commit-tree',
    tree,
    '-m',
    `Before/after screenshots for PR #${args.pr}`,
  );
  if (args['dry-run'] === true) {
    console.error(`dry run: would push ${commit} to ${remote} ${ref}`);
  } else {
    git('push', '--force', remote, `${commit}:refs/heads/${ref}`);
  }

  const raw = `https://raw.githubusercontent.com/${slug}/${ref}/pr-${args.pr}`;
  const lines = [
    '## Before → After',
    '',
    'Devtools panel on a scripted document (`scripts/capture-before-after/`), 1280×800 unless noted.',
    '',
  ];
  for (const f of files) {
    const titleFile = path.resolve(args.dir, `${f}.title`);
    const title = escapeHtml(
      fs.existsSync(titleFile) ? fs.readFileSync(titleFile, 'utf8') : f,
    );
    lines.push(
      `### ${title}`,
      '',
      `<img src="${raw}/${encodeURIComponent(f)}" alt="${title}: before and after">`,
      '',
    );
  }
  console.log(lines.join('\n'));
}

const [command, ...rest] = process.argv.slice(2);
const commands = { shoot, compose, publish };
if (!Object.hasOwn(commands, command ?? '')) {
  console.error(
    'usage: node scripts/capture-before-after/index.mjs <shoot|compose|publish> [--options]',
  );
  process.exit(2);
}
await commands[command](parseArgs(command, rest));
