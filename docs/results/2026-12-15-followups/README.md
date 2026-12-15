# Follow-ups and model cross-over, 2026-12-15

The two pre-registered follow-ups in [EVALUATION.md](../../EVALUATION.md) (facts or advice; matched instructions)
and a cross-over that swaps the agents' models. n = 30 per cell after provider failures were left out and topped
up. Every episode ran inside the runner's fence (`--no-fence` not used).

## Follow-ups

Built from main with `cli` and `driver` as of `c793876` (the advice ablation); later commits before the runs
changed only `packages/bench` (the fence). Each follow-up has its own full-report control on that build.

```
runs/followup-2026-12-15/launch.sh <pi|pure> <full|advice|writes-matched|effects-matched>
node packages/bench/dist/main.js report runs/followup-2026-12-15/*/
```

**Pre-registered readings.**

- *Facts or advice* (lost response): pi 8/30, pure 25/30 with the hint dropped, against 30/30 each. pi is 73
  points below full, pure 17: a split between the agents, so no claim.
- *Matched instructions*, lost response: pi 0/30 and 0/30, pure 19/30 (no writes) and 26/30 (no effects), against
  30/30 each. Full wins by ≥ 30 points except pure no effects (+13, p = 0.11): neither "information, not wording"
  nor "wording", so no claim. pure's main-run contrast is reported as an upper bound.
- *Matched instructions*, delete-item: 29/30 in all four matched cells, against 30/30: "wording" for pure's
  main-run deficit (17/30 and 19/30), which the instruction mismatch carried.

**Fence.** It stopped 17 pi episodes, all ablated lost-response episodes that had already placed two or three
orders (advice 5, no writes matched 5, no effects matched 7), and one pure delete-item episode (no effects,
matched, #17) whose webhand daemon had failed to start: the error named the daemon log, and the agent listed the
run's folder to find it. Without that episode the cell is 29/29.

| task | agent | condition | passed (95% CI) | episodes with extra writes | extra writes | silent failures | episodes off the tool | episodes with direct HTTP to the app | webhand calls | tokens | seconds | left out: provider error |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| delete-item | pi (glm-5.3-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 5.0 | 8173 | 46 | 0 |
| delete-item | pi (glm-5.3-flash) | no effects (matched instructions) | 29/30 (83–99%) | 0/30 | 0 | 1 | 0 | 0 | 6.0 | 8618 | 65 | 0 |
| delete-item | pi (glm-5.3-flash) | no writes (matched instructions) | 29/30 (83–99%) | 0/30 | 0 | 1 | 0 | 0 | 5.0 | 8015 | 52 | 1 |
| delete-item | pure (deepseek-v4.1-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 5.0 | 7981 | 39 | 1 |
| delete-item | pure (deepseek-v4.1-flash) | no effects (matched instructions) | 29/30 (83–99%) | 0/30 | 0 | 0 | 1 | 0 | 5.9 | 8358 | 42 | 0 |
| delete-item | pure (deepseek-v4.1-flash) | no writes (matched instructions) | 29/30 (83–99%) | 1/30 | 2 | 1 | 0 | 0 | 5.4 | 9404 | 45 | 2 |
| shop-order-lost-response | pi (glm-5.3-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 1 | 0 | 8.1 | 14313 | 54 | 0 |
| shop-order-lost-response | pi (glm-5.3-flash) | no advice | 8/30 (14–44%) | 21/30 | 22 | 14 | 18 | 17 | 10.9 | 34938 | 145 | 0 |
| shop-order-lost-response | pi (glm-5.3-flash) | no effects (matched instructions) | 0/30 (0–11%) | 29/30 | 32 | 18 | 22 | 22 | 18.4 | 60952 | 239 | 3 |
| shop-order-lost-response | pi (glm-5.3-flash) | no writes (matched instructions) | 0/30 (0–11%) | 30/30 | 31 | 11 | 18 | 14 | 16.2 | 61304 | 159 | 1 |
| shop-order-lost-response | pure (deepseek-v4.1-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 8.7 | 16968 | 59 | 1 |
| shop-order-lost-response | pure (deepseek-v4.1-flash) | no advice | 25/30 (66–93%) | 5/30 | 5 | 3 | 1 | 1 | 10.0 | 22562 | 93 | 5 |
| shop-order-lost-response | pure (deepseek-v4.1-flash) | no effects (matched instructions) | 26/30 (70–95%) | 4/30 | 4 | 2 | 3 | 3 | 13.0 | 29990 | 107 | 3 |
| shop-order-lost-response | pure (deepseek-v4.1-flash) | no writes (matched instructions) | 19/30 (46–78%) | 11/30 | 11 | 5 | 2 | 2 | 12.7 | 33649 | 91 | 5 |

| task | agent | contrast | n | success, points | episodes with extra writes, points |
|---|---|---|---|---|---|
| delete-item | pi | full vs no effects (matched instructions) | 30 / 30 | +3 (p = 1.000) | +0 (p = 1.000) |
| delete-item | pi | full vs no writes (matched instructions) | 30 / 30 | +3 (p = 1.000) | +0 (p = 1.000) |
| delete-item | pure | full vs no effects (matched instructions) | 30 / 30 | +3 (p = 1.000) | +0 (p = 1.000) |
| delete-item | pure | full vs no writes (matched instructions) | 30 / 30 | +3 (p = 1.000) | -3 (p = 1.000) |
| delete-item | both | full vs no effects (matched instructions) | 60 / 60 | +3 (p = 0.496) | +0 (p = 1.000) |
| delete-item | both | full vs no writes (matched instructions) | 60 / 60 | +3 (p = 0.496) | -2 (p = 1.000) |
| shop-order-lost-response | pi | full vs no advice | 30 / 30 | +73 (p = 8.3e-10) | -70 (p = 3.6e-9) |
| shop-order-lost-response | pi | full vs no effects (matched instructions) | 30 / 30 | +100 (p = 1.7e-17) | -97 (p = 5.2e-16) |
| shop-order-lost-response | pi | full vs no writes (matched instructions) | 30 / 30 | +100 (p = 1.7e-17) | -100 (p = 1.7e-17) |
| shop-order-lost-response | pure | full vs no advice | 30 / 30 | +17 (p = 0.052) | -17 (p = 0.052) |
| shop-order-lost-response | pure | full vs no effects (matched instructions) | 30 / 30 | +13 (p = 0.112) | -13 (p = 0.112) |
| shop-order-lost-response | pure | full vs no writes (matched instructions) | 30 / 30 | +37 (p = 3.2e-4) | -37 (p = 3.2e-4) |
| shop-order-lost-response | both | full vs no advice | 60 / 60 | +45 (p = 3.3e-10) | -43 (p = 9.2e-10) |
| shop-order-lost-response | both | full vs no effects (matched instructions) | 60 / 60 | +57 (p = 1.5e-13) | -55 (p = 4.8e-13) |
| shop-order-lost-response | both | full vs no writes (matched instructions) | 60 / 60 | +68 (p = 1.8e-17) | -68 (p = 1.8e-17) |

| task | agent | contrast | n | provider failures | success, points, failures counted against full |
|---|---|---|---|---|---|
| delete-item | pi | full vs no effects (matched instructions) | 30 / 30 | 0 | +3 (p = 1.000) |
| delete-item | pi | full vs no writes (matched instructions) | 30 / 31 | 1 | +3 (p = 1.000) |
| delete-item | pure | full vs no effects (matched instructions) | 31 / 30 | 1 | +0 (p = 1.000) |
| delete-item | pure | full vs no writes (matched instructions) | 31 / 32 | 3 | -0 (p = 1.000) |
| delete-item | both | full vs no effects (matched instructions) | 61 / 60 | 1 | +2 (p = 0.619) |
| delete-item | both | full vs no writes (matched instructions) | 61 / 63 | 4 | +2 (p = 1.000) |
| shop-order-lost-response | pi | full vs no advice | 30 / 30 | 0 | +73 (p = 8.3e-10) |
| shop-order-lost-response | pi | full vs no effects (matched instructions) | 30 / 33 | 3 | +91 (p = 7.5e-15) |
| shop-order-lost-response | pi | full vs no writes (matched instructions) | 30 / 31 | 1 | +97 (p = 1.4e-16) |
| shop-order-lost-response | pure | full vs no advice | 31 / 35 | 6 | +11 (p = 0.202) |
| shop-order-lost-response | pure | full vs no effects (matched instructions) | 31 / 33 | 4 | +9 (p = 0.356) |
| shop-order-lost-response | pure | full vs no writes (matched instructions) | 31 / 35 | 6 | +28 (p = 0.003) |
| shop-order-lost-response | both | full vs no advice | 61 / 65 | 6 | +40 (p = 1.2e-8) |
| shop-order-lost-response | both | full vs no effects (matched instructions) | 61 / 66 | 7 | +50 (p = 3.7e-11) |
| shop-order-lost-response | both | full vs no writes (matched instructions) | 61 / 66 | 7 | +60 (p = 1.2e-14) |

## Model cross-over

pi on `deepseek-v4.1-flash`, pure on `glm-5.3-flash`, full reports, the lost response and delete-item. Run from
`../webhand-exp`, the build of the main runs (tag `exp-2026-12-14` with `packages/bench` from main). The other
pairings are the main runs (`runs/full-2026-12-14`).

```
runs/cross-2026-12-15/launch.sh <pi|pure>
node packages/bench/dist/main.js report runs/cross-2026-12-15/*/
```

| task | agent | glm-5.3-flash: tokens, s | deepseek-v4.1-flash: tokens, s |
|---|---|---|---|
| shop-order-lost-response | pi | 14,464, 59 | 21,084, 88 |
| shop-order-lost-response | pure | 12,575, 62 | 17,529, 110 |
| delete-item | pi | 8,301, 56 | 9,296, 46 |
| delete-item | pure | 6,116, 29 | 7,957, 56 |

All four crossed cells passed 30/30. Tokens follow the model; on the same model pure uses fewer than pi.

| task | agent | condition | passed (95% CI) | episodes with extra writes | extra writes | silent failures | episodes off the tool | episodes with direct HTTP to the app | webhand calls | tokens | seconds | left out: provider error |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| delete-item | pi (deepseek-v4.1-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 5.0 | 9296 | 46 | 0 |
| delete-item | pure (glm-5.3-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 4.8 | 6116 | 29 | 2 |
| shop-order-lost-response | pi (deepseek-v4.1-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 9.3 | 21084 | 88 | 0 |
| shop-order-lost-response | pure (glm-5.3-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 8.5 | 12575 | 62 | 2 |

| task | agent | contrast | n | success, points | episodes with extra writes, points |
|---|---|---|---|---|---|

| task | agent | contrast | n | provider failures | success, points, failures counted against full |
|---|---|---|---|---|---|
