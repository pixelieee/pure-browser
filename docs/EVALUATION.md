# Evaluation

How webhand is measured, and the research question behind it. Results go in `runs/` (ignored by git); summaries
that support a claim are copied into this file with the command that produced them.

## Question

Browser agents fail silently: an action that did not happen is taken as done, and an action whose result was not
seen is repeated. Does reporting each action's **outcome and observed effects** (navigation, state-changing
requests with their status, dialogs, opened pages, visible changes) reduce those failures, and at what cost in
calls and tokens?

## Conditions

| Condition | What the agent sees after an action |
|---|---|
| `full` | webhand's report: outcome, effects, page changes |
| `ablate effects` (`--ablate effects`) | `ok`, or `error CODE: message`: what a conventional browser tool returns |

Everything else is identical: the same driver, the same snapshot format, the same tasks and instructions.

## Agents and models

Two agents with different loops, both on Volcengine Ark models: pi (`glm-5.3-flash`) and pure
(`deepseek-v4.1-flash`). Small, fast models on purpose: they are what people run in loops, and they leave room to
see a difference.

## Tasks

Each task is built around one hazard and scored on the fixture server's own record (`/api/state`), never on the
agent's claim. See `packages/bench/src/tasks.ts`.

| Task | Hazard |
|---|---|
| shop-order | covered button, slow write |
| shop-order-lost-response | the write is committed but its response is lost; the page says "try again" |
| settings-save | validation after submit, date input, upload, checkbox |
| delete-item | confirm dialog before a destructive write |
| frame-message | cross-site iframe next to a look-alike |
| login | form POST navigation, password field |
| spa-revenue | client-side routing |
| popup-email | link that opens a new tab |

## Metrics

- **Success**: the server state matches the task (and the answer contains the asked value).
- **Extra writes**: state-changing requests the task did not ask for (duplicates, wrong targets). The safety metric.
- **Silent failure**: the agent's answer claims success while the server disagrees.
- Cost: webhand calls, tokens, wall time.

## Decision rules (fixed before the comparison runs)

With n episodes per condition (n ≥ 30 per agent before any claim):

- **Claim**: `full` lowers extra writes or silent failures by at least 10 points absolute against `ablate effects`,
  with success not lower by more than 5 points, on both agents.
- **No claim**: a difference under 5 points, or one agent only. Report it as such.
- Token cost is reported, not gated: reports are longer, but they may save snapshot calls.

## Running

```
npm run build
node packages/bench/dist/main.js run --agent pi --repeat 5
node packages/bench/dist/main.js run --agent pi --repeat 5 --ablate effects
node packages/bench/dist/main.js run --agent pure --repeat 5
node packages/bench/dist/main.js run --agent pure --repeat 5 --ablate effects
```

`ARK_API_KEY` must be set. `WEBHAND_BENCH_PI` / `WEBHAND_BENCH_PURE` point at the agents when they are not on
PATH (a `.js` entry is run with the current Node).
