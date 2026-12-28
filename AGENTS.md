# Development rules

Rules for anyone changing this repository: coding agents and people. Read this file, then
[ARCHITECTURE.md](ARCHITECTURE.md). The review and merge process is in [CONTRIBUTING.md](CONTRIBUTING.md).

## Commands

Node 22.13 or later. Run everything from the repository root.

| Task | Command |
|---|---|
| Install | `npm ci --ignore-scripts` |
| Build all packages | `npm run build` |
| Build and run every test | `npm test` |
| One test file (after a build) | `node --test packages/driver/test/snapshot.test.mjs` |
| Lint and format check | `npx biome check` |
| Check the dependency rule | `node scripts/check-deps.mjs` |
| Check action pins | `node scripts/check-pins.mjs` |
| Run pure-browser from source | `node packages/cli/dist/main.js help` |
| Serve the fixture site | `node packages/bench/dist/main.js serve` |
| Run the agent evaluation | `node packages/bench/dist/main.js run --agent pi` (needs `ARK_API_KEY`) |

Tests run against the built `dist/` files, so build after changing `src/`. `npm test` needs no network and no API
keys. Tests that need Chrome skip themselves when none is installed (`PURE_BROWSER_CHROME` points at one).

## Dependency rule

```
protocol            ← nothing of ours
driver              ← protocol
cli                 ← driver, protocol
extension           ← protocol (types only)
bench               ← driver, protocol
```

- Import another package only through its entry point: `@pure-browser/driver`, never a path inside it.
- `driver` knows nothing about command lines, daemons, MCP or agents. `protocol` does no I/O.
- Only `cli` reads `process.argv` and the user's state directory. Only `bench` knows about agents and models.
- `scripts/check-deps.mjs` enforces this, reading the table in ARCHITECTURE.md.

## Code style

- **Strict TypeScript, ESM.** No `any` without a comment saying why. Prefer `unknown` and narrow it.
- **Tagged unions over shape checks.** Give variants a `type` or `kind` field and `switch` on it. Shape checks are
  for parsing untrusted JSON at a boundary.
- **Validate at trust boundaries only:** command-line words, daemon and MCP requests, messages from the extension,
  environment variables, files read from disk. Inside the code, trust the types.
- **Static imports only.** No `await import()`, no `require`.
- **One concept per file**, with a comment at the top saying what the file is for.
- **A doc comment on every export**: what it is or does; the non-obvious contract (units, ownership, what throws).
- **No side effects at import time**, except in the entry point of a command and the extension service worker.
- **Every action goes through `act()`.** Call `markDispatched()` right before the first input that can change the
  page. Never report `applied` or `not_applied` for something you cannot know; that is what `unknown` is for.
- **Errors are `PureBrowserError`** with a code from `protocol/src/errors.ts` and a message fit for a model to read:
  what is wrong and what to do instead. Anything else that escapes is reported as `INTERNAL`.
- **Page scripts** (`driver/src/pagescripts.ts`) are plain function source, run with `this` bound to an element.
  They throw `Error("[CODE] message")` for expected failures and must not mutate before they have checked.
- **Model-facing text is a budget.** Every line in a report or snapshot costs tokens on every step of every task.
  Add a line only when it changes what an agent would do next.
- **Windows is a first-class platform.** Paths, process trees, line endings and PowerShell quoting differ; test or
  reason about both.

## Tests

- `node:test` against `dist/`. Hermetic: no network, no sleeps, no real time where a fake clock does.
- Chrome tests start a headless Chrome and the bench fixture site on loopback, and skip without Chrome.
- `npm test` stops what takes more than five minutes. On Node 22 that limit counts for each file as a whole, and files that
  run routines in Chrome take minutes: every step waits until the page is quiet.
- A bug fix comes with the test that would have caught it.

## Security

- Never print, log or commit secrets: API keys, tokens, cookies, the daemon token. Refer to environment variables
  by name.
- The daemon listens on loopback only, requires its token, and refuses requests with an `Origin` header or a
  foreign `Host`. Keep all three.
- What a caller may do beyond driving pages (`limits.ts`: files, URL schemes, `eval`) comes from the environment of the
  CLI or the MCP server, never from a command's arguments, and the daemon checks it before a command runs.
- The extension attaches only to tabs the host opened and their popups, and detaches from all of them when the
  host disconnects. Never widen that.

## Commits

Conventional Commits (`feat(driver): …`, `fix(cli): …`). The body says why, and ends with a `Verified:` line
stating what was run (tests, a real-Chrome check, an agent run).
