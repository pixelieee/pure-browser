# A strong model, 2026-12-16

The pre-registered follow-up "Secondary: a strong model" in [EVALUATION.md](../../EVALUATION.md):
`shop-order-lost-response`, n = 30 per cell, pure built from pixelieee/pure-agent `28bf7a1`, instructions in the
task message, fence on, the build of the main runs (tag `exp-2026-12-14`). No provider failures, no fenced episodes.

```
runs/strong-2026-12-16/launch.sh <astra-full|astra-effects|dsk-full|dsk-effects> 30
node packages/bench/dist/main.js report runs/strong-2026-12-16/*/
```

## Reading

- gpt-6.3-astra: full 30/30, `ablate effects` 30/30. Within 10 points: **the claim does not reach this model**. With
  only `ok` after each action it placed one order every time.
- Cost on astra: 8.0 vs 9.1 webhand calls, 68.2k vs 74.8k tokens (most of them cache reads), 53 vs 50 s per
  episode. The cost gap seen on the small models (a fifth to a half of the tokens) is not there either.
- deepseek-v4.1-flash on the same pure build (the control): full 28/30, no effects 3/30, duplicates in 25/30. The
  main run's gap (29/30 vs 8/30, pure 0.1.0) holds on the newer build.

## Why astra did not duplicate

It checked. In all 60 astra episodes, with or without effect reports, it opened "My orders" after placing the
order and before answering, found the order there and answered with its number. deepseek also opened "My orders"
in 27 and 28 of its episodes, but without effect reports it retried first and checked after.

## A confound to know about

pure loads skills from `~/.agents/skills`, and the machine has one there (`ego-browser`, a guide for another
browser tool). astra loaded it and ran `ego-browser skill` (which prints a usage guide) at the start of every one of
its 60 episodes; it never used that tool for the task. deepseek never loaded it. Both astra conditions had it, so
the full-vs-no-effects contrast is unaffected, but whether the guide made astra more careful is not known. A clean
rerun would point the agent's home at an empty folder.

## Report

| task | agent | condition | passed (95% CI) | episodes with extra writes | extra writes | silent failures | episodes off the tool | episodes with direct HTTP to the app | webhand calls | tokens | seconds | left out: provider error |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| shop-order-lost-response | pure (deepseek-v4.1-flash) | full [pure 28bf7a1] | 28/30 (79–98%) | 0/30 | 0 | 0 | 0 | 0 | 9.2 | 29613 | 123 | 0 |
| shop-order-lost-response | pure (deepseek-v4.1-flash) | no effects [pure 28bf7a1] | 3/30 (3–26%) | 25/30 | 25 | 13 | 2 | 2 | 14.1 | 49003 | 213 | 0 |
| shop-order-lost-response | pure (gpt-6.3-astra) | full [pure 28bf7a1] | 30/30 (89–100%) | 0/30 | 0 | 0 | 30 | 0 | 8.0 | 68163 | 53 | 0 |
| shop-order-lost-response | pure (gpt-6.3-astra) | no effects [pure 28bf7a1] | 30/30 (89–100%) | 0/30 | 0 | 0 | 30 | 0 | 9.1 | 74819 | 50 | 0 |

| task | agent | contrast | n | success, points | episodes with extra writes, points |
|---|---|---|---|---|---|
| shop-order-lost-response | pure | full vs no effects [pure 28bf7a1] | 60 / 60 | +42 (p = 5.8e-8) | -42 (p = 2.5e-9) |
| shop-order-lost-response | both | full vs no effects [pure 28bf7a1] | 60 / 60 | +42 (p = 5.8e-8) | -42 (p = 2.5e-9) |

| task | agent | contrast | n | provider failures | success, points, failures counted against full |
|---|---|---|---|---|---|
| shop-order-lost-response | pure | full vs no effects [pure 28bf7a1] | 60 / 60 | 0 | +42 (p = 5.8e-8) |
| shop-order-lost-response | both | full vs no effects [pure 28bf7a1] | 60 / 60 | 0 | +42 (p = 5.8e-8) |
