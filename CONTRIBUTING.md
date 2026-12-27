# Contributing

1. Read [AGENTS.md](AGENTS.md) and [ARCHITECTURE.md](ARCHITECTURE.md).
2. Branch from `main`. Keep a change to one purpose.
3. Before pushing: `npm test`, `npx biome check`, `node scripts/check-deps.mjs`.
4. If the change touches how agents experience pure-browser (report text, snapshot format, errors, a new command), run
   the agent evaluation before and after and put both numbers in the pull request:
   `node packages/bench/dist/main.js run --agent pi --repeat 3`.
5. Open a pull request. CI must pass (`ci-ok`). One approving review merges it.

## What gets a change accepted

- It keeps the outcome contract: no action reports a certainty it does not have.
- It makes reports shorter or more useful for an agent, not longer for completeness.
- It adds no run-time dependency unless there is no reasonable alternative.
- It works on Windows, macOS and Linux.
