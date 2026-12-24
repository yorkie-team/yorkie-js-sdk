# Yorkie JavaScript SDK

pnpm monorepo with multiple packages for building collaborative editing applications.

## Development Commands

```sh
pnpm i                       # Install (pnpm enforced)
pnpm sdk build               # Build core SDK
pnpm sdk build:proto         # Regenerate protobuf code (buf generate)
pnpm lint                    # ESLint with auto-fix (zero warnings enforced)

# Tests require a running Yorkie server:
docker compose -f docker/docker-compose.yml up --build -d
pnpm sdk test                # Run all SDK tests (waits for the server first)
pnpm sdk test test/integration/tree_test.ts  # Specific test file
```

Package filters: `pnpm sdk`, `pnpm react`, `pnpm schema`, `pnpm prosemirror`, `pnpm widgets`, `pnpm devtools`

## After Making Changes

Always run before submitting:
```sh
pnpm verify:fast   # lint, licence headers, doc links, build, unit tests (~30s, no server)
pnpm sdk test      # plus the integration suites, with the server above running
```

## Language

Write code comments, docs, commit messages, and PRs in English.

## Task Workflow

1. **Plan** — write `docs/tasks/active/YYYYMMDD-<slug>-todo.md` before code;
   update `docs/design/` if architecture changes.
2. **Branch + commit** — topic branch from `main`; each commit
   `pnpm verify:fast` green. `bash scripts/setup.sh` installs hooks that check
   this for you — lint-staged on commit, `verify:fast` on push.
3. **Self review** — `/self-review`: review → fix → re-verify over the full
   branch diff, **max 3 rounds, stopping at the first round with no blocking
   findings**. Log each round in `*-lessons.md`; a finding you believe is wrong
   goes there with evidence.
4. **Open PR** — rebase onto the base first (`origin/main`, or
   `upstream/main` from a fork). Body = Summary + Test plan.
5. **Before merge** — `bash scripts/tasks-archive.sh && bash scripts/tasks-index.sh`,
   and turn anything left under "Out of scope" / "Open" in the todo into an
   issue. `node scripts/tasks-check.mjs --base origin/main --remote` (CI runs
   it on every PR) warns when a finished task is still in `active/`.

## UI Changes: Before → After

A PR that changes what the devtools panel shows puts a Before → After pair per
affected view in its body. Logic-only changes skip this. The script is
`scripts/capture-before-after/index.mjs`; its header lists every option.

- The panel needs extension APIs, so `shoot` bundles it with a mocked `chrome`
  and a scripted document from `scripts/capture-before-after/scenarios/`
  (`full`, `empty`, `replay-error`, `version-mismatch`). Add a scenario when a
  change needs one.
- Shoot "before" with `--root` at a `main` worktree and "after" on the branch;
  each bundles its own panel and SDK. Default 1280×800; add docked-bottom
  (`--width 1280 --height 320`) or docked-side (`--width 420 --height 900`)
  when the layout changes, and `--theme dark` for styles.
- Playwright is not a dependency here: `npm i -g playwright && npx playwright
  install chromium` once, or set `PLAYWRIGHT_MODULE` to a playwright package.
- Publish once the PR number exists. Images go to an `assets/pr-<n>` branch,
  never the PR branch; keep that branch after merge since the body links it.
  `publish` pushes to `origin`, so a fork contributor's images live in the
  fork's `assets/pr-<n>`; a maintainer passes `--remote upstream` (the main
  repo's remote) to keep them in the main repo.
- Run the commands from the repo root.

```sh
git worktree add ../js-sdk-main origin/main && (cd ../js-sdk-main && pnpm i)
node scripts/capture-before-after/index.mjs shoot --root ../js-sdk-main --scenario full --out .captures/before/full.png
node scripts/capture-before-after/index.mjs shoot --scenario full --out .captures/after/full.png
node scripts/capture-before-after/index.mjs compose --out .captures/pr \
  --pair "Full|.captures/before/full.png|.captures/after/full.png"
node scripts/capture-before-after/index.mjs publish --pr <n> --dir .captures/pr   # prints the Markdown
```

## Project Docs

- **Design docs**: `docs/design/` for architectural context. New docs use [TEMPLATE.md](docs/design/TEMPLATE.md).
- **Task tracking**: `docs/tasks/active/` for in-progress, `docs/tasks/archive/` for completed. Use `YYYYMMDD-<slug>-{todo,lessons}.md` pairs.
- **Setup**: `bash scripts/setup.sh` once per clone points `core.hooksPath` at the tracked `.githooks/` and installs the Claude Code hooks (from a `$GIT_DIR` snapshot, wired in the gitignored `.claude/settings.local.json`).

## Packages

- **`sdk`** (`@yorkie-js/sdk`) — Core: client, documents, CRDTs, protobuf API
- **`react`** (`@yorkie-js/react`) — React hooks/providers
- **`prosemirror`** (`@yorkie-js/prosemirror`) — ProseMirror binding
- **`widgets`** (`@yorkie-js/widgets`) — Drop-in Custom Elements (`<yorkie-comments>`), one CDN entry that lazy-loads a bundled SDK chunk
- **`schema`** (`@yorkie-js/schema`) — ANTLR-based schema validation (`antlr/YorkieSchema.g4`)
- **`devtools`** (`@yorkie-js/devtools`) — Chrome extension (Plasmo)

## Gotchas

- Protobuf source of truth is in [yorkie-team/yorkie](https://github.com/yorkie-team/yorkie/tree/main/api), not this repo — except `src/api/google/rpc/error_details.proto`, a copy of googleapis' (`buf.build/googleapis/googleapis`)
- ESLint enforces zero warnings — CI and pre-commit hooks will reject any warnings
- Never hand-edit `src/api/{yorkie/v1,google/rpc}/*_pb.ts` or `packages/schema/antlr/*.ts` — regenerate (`pnpm sdk build:proto`, `pnpm schema build:schema`)
- Every source file under `packages/*/src`, `packages/*/test` and `scripts/` needs the Apache 2.0 header (`pnpm verify:license`)
- Tests use Vitest with custom-jsdom environment
- Use `.only` on `describe`/`it` blocks to run specific tests within a file
- Prettier config: single quotes, trailing commas, 80 char width

## Key Design Pattern

Internal state uses CRDTs (`crdt/`). Users interact through JSON proxies (`json/`) that automatically generate operations on mutation. Every operation is tagged with a `TimeTicket` (lamport timestamp + actorID).
