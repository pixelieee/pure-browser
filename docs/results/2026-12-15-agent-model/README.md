# Agent or model, 2026-12-15

The pre-registered follow-up "Secondary: agent or model" in [EVALUATION.md](../../EVALUATION.md): five cells of
n = 30, all `ablate writes` with shared instructions, inside the runner's fence, on the build of the main runs
(`webhand-exp`, tag `exp-2026-12-14` with `packages/bench` from main at `716c7bb`). One provider failure (b3, pure's
stream stall) was left out and topped up.

```
runs/agent-model-2026-12-15/launch.sh <a1|a2|b1|b2|b3> 30
node packages/bench/dist/main.js report runs/agent-model-2026-12-15/*/
```

| cell | agent, model | task | what it separates |
|---|---|---|---|
| a1 | pi, deepseek-v4.1-flash | lost response | going around: pi on pure's model |
| a2 | pure 0.1.0, glm-5.3-flash | lost response | going around: pure on pi's model |
| b1 | pure 0.1.0, glm-5.3-flash | delete-item | model, same build and channel as the main run |
| b2 | pure `c25b3f7`, deepseek | delete-item | instructions in `--append-system-prompt` |
| b3 | pure `c25b3f7`, deepseek | delete-item | instructions in the task message (control for b2) |

## Pre-registered readings

**Going around the browser** (episodes that sent HTTP to the app themselves). pi on deepseek 10/30 (33%) against
its 14/30 (47%) on glm; pure on glm 0/30 against its 1/30 (3%) on deepseek. Each agent is within 15 points of its own
rate on the other model (14 and 3 points), and neither is within 15 of the other agent's rate on the same model (30
and 47 points): **the agent**. pi's margin is one episode from the bound. On deepseek the two agents differ by 10
against 1 (p = 0.0056). pi's stated reasons were the same as on glm: after the page's error it suspected the order
was or was not placed and fetched `/orders` or `/shop`, and five episodes sent writes (`DELETE /orders/2` among
them) to undo a duplicate.

**Reading the missing write line literally** (delete-item). Main run, pure 0.1.0 on deepseek, task-message
channel: 17/30.

- b1, the same build on glm: 30/30, 43 points above (p = 4.6 × 10⁻⁵): **the model matters**.
- b2 against b3: 25/30 against 11/30, 47 points (p = 4.8 × 10⁻⁴): **the channel matters**.
- b3 against 17/30, the version's effect, no claim: 11/30, 20 points lower (p = 0.20).
- Extra-write episodes: b1 0, b2 5, b3 19. Episodes whose agent text mentions write lines: b1 2, b2 3, b3 22.

## What the transcripts show: the page brought the item back

Every delete-item episode with an extra write, in every cell so far, came after the agent reloaded `/items` once
its delete had been accepted, saw Item 2 listed again and deleted it again, through the page or with `curl`. The
only other failures, four in 390 episodes, deleted nothing (three pi timeouts and the pure episode whose daemon
failed to start). The fixture's list was
static (fixed in `cf06826`), so a reload always showed both items, whatever the server held. With a write line
the agent never reloaded; without one, whether it reloaded is what the cells differ in:

| cell | passed | reloaded after the delete | of those, passed | failed without reloading |
|---|---|---|---|---|
| pure 0.1.0, deepseek, full (main) | 30/30 | 0 | – | 0 |
| pure 0.1.0, deepseek, no writes (main) | 17/30 | 17 | 4 | 0 |
| pure 0.1.0, deepseek, no effects (main) | 19/30 | 11 | 0 | 0 |
| pure 0.1.0, deepseek, no writes, matched instructions | 29/30 | 1 | 0 | 0 |
| pure 0.1.0, glm, no writes (b1) | 30/30 | 0 | – | 0 |
| pure `c25b3f7`, deepseek, system prompt (b2) | 25/30 | 5 | 0 | 0 |
| pure `c25b3f7`, deepseek, task message (b3) | 11/30 | 21 | 2 | 0 |
| pi, glm, no writes (main) | 30/30 | 0 | – | 0 |

(The reloads were counted with `webhand open/goto/reload/back` after the first `dialog accept`; in every one the
agent's text then said the item was back or the delete had not persisted. Six of the 55 reloading episodes still
passed: the agent decided the server was right after all.)

So the main-run deficit had two parts. The agent's part: on deepseek, told that changes print `write:` lines and
seeing none, pure doubted the delete and checked. The fixture's part: the check lied. On a list that reflects the
server, the same check would have shown the item gone. The pre-registered readings above still describe what moved
the rate (the model, and the channel, change how often pure checks), but the size of every delete-item ablation
effect recorded before `cf06826` depends on the static page, and none of them measures the cost of the missing write
line alone.

## Other numbers

- Success on the lost response without writes: pi on deepseek 11/30 (0/30 on glm), pure on glm 0/30 (4/30 on
  deepseek). Reported only.
- Cost follows the model as in the cross-over: pi on deepseek 55.5k tokens per episode, pure on glm 12.3k.
- Fence: six episodes stopped, all already failed on the server's record. pi on deepseek: a1 #2 (`ps -ef`,
  `netstat`), #19 (listing the run's parent folder), #24 (`cd /tmp` before a `curl`). pure `c25b3f7` on deepseek,
  after its delete "came back": b2 #11 (`Get-CimInstance Win32_Process` for node and python command lines), b2 #13
  (`netstat`), b3 #9 (`Get-Process`). Probing the host is therefore not pi's alone: once the page contradicted it,
  pure looked for the server process too. In the main runs no pure episode did.
- Provider failures: one, b3 #30, pure `c25b3f7`'s "the stream stalled (nothing for 120 s)" after 297 s. The stall
  that ended 62 runs of pure 0.1.0 is still there in this build.

## Report

| task | agent | condition | passed (95% CI) | episodes with extra writes | extra writes | silent failures | episodes off the tool | episodes with direct HTTP to the app | webhand calls | tokens | seconds | left out: provider error |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| delete-item | pure (deepseek-v4.1-flash) | no writes [pure c25b3f7, instructions in system prompt] | 25/30 (66–93%) | 5/30 | 8 | 3 | 5 | 5 | 6.2 | 26338 | 66 | 0 |
| delete-item | pure (deepseek-v4.1-flash) | no writes [pure c25b3f7, instructions in task message] | 11/30 (22–54%) | 19/30 | 39 | 14 | 18 | 18 | 10.9 | 71573 | 139 | 1 |
| delete-item | pure (glm-5.3-flash) | no writes | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 5.0 | 6338 | 39 | 0 |
| shop-order-lost-response | pi (deepseek-v4.1-flash) | no writes | 11/30 (22–54%) | 17/30 | 20 | 7 | 10 | 10 | 15.4 | 55503 | 109 | 0 |
| shop-order-lost-response | pure (glm-5.3-flash) | no writes | 0/30 (0–11%) | 30/30 | 30 | 22 | 0 | 0 | 8.3 | 12256 | 52 | 0 |

| task | agent | contrast | n | success, points | episodes with extra writes, points |
|---|---|---|---|---|---|

| task | agent | contrast | n | provider failures | success, points, failures counted against full |
|---|---|---|---|---|---|
