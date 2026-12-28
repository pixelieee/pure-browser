# Full comparison, 2026-12-14/15

8 tasks × 3 conditions × 2 agents, n = 30 per cell after provider failures were left out and topped up. The two pi
ablations were paused when agents reached outside the run (EVALUATION.md, threats) and finished on 2026-12-15 under
the runner's fence, from a checkout of its own (tag `exp-2026-12-14` with `packages/bench` from main, so the same
cli and driver); the fence stopped one episode, pi no effects lost-response #27, which had placed two orders.
1,508 episodes in all, 68 of them ended by a provider failure.

The agents used `cli`, `driver` and `protocol` as of `02c8cd4` (tag `exp-2026-12-14`), unchanged through `cf30f23`, where the episodes
were scored and reported:

```
node packages/bench/dist/main.js report runs/full-2026-12-14/*/
```

## Per agent and condition, all tasks

| agent | condition | episodes | passed | passed, other 7 tasks | silent failures | episodes with direct HTTP | tokens, mean | lost-response: calls, tokens |
|---|---|---|---|---|---|---|---|---|
| pi | full | 240 | 99% | 99% | 0 | 0 | 10,226 | 8.1, 14,464 |
| pi | no writes | 240 | 87% | 100% | 13 | 14 | 16,133 | 16.3, 57,823 |
| pi | no effects | 240 | 86% | 98% | 19 | 18 | 17,132 | 16.7, 73,075 |
| pure | full | 240 | 98% | 99% | 0 | 1 | 13,605 | 8.9, 17,529 |
| pure | no writes | 240 | 81% | 91% | 27 | 12 | 24,549 | 13.2, 35,041 |
| pure | no effects | 240 | 84% | 92% | 23 | 10 | 23,839 | 15.2, 39,589 |

## delete-item: what the extra writes were

No episode in any condition deleted Item 1, the other real item. pure's ablated extra writes were repeated
`DELETE` of Item 2 (idempotent on this server) and `DELETE` of ids that do not exist (99 ×5, 999 ×4, 0, null),
sent while probing the API. pi had none.

| | episodes with extra writes | repeats of Item 2 | other ids |
|---|---|---|---|
| pure no writes (n = 30) | 13 | 21 | 4 |
| pure no effects (n = 30) | 10 | 21 | 7 |

## Agents noticing the missing write lines

Episodes whose agent text mentions write lines (shared instructions describe them in every condition): pi no
writes 7/240, pi no effects 15/240, pure no writes 102/240, pure no effects 132/240 (all episodes, before
exclusions). See the matched-instructions follow-up in EVALUATION.md.

## Report

| task | agent | condition | passed (95% CI) | episodes with extra writes | extra writes | silent failures | episodes off the tool | episodes with direct HTTP to the app | webhand calls | tokens | seconds | left out: provider error |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| delete-item | pi (glm-5.3-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 5.0 | 8301 | 56 | 0 |
| delete-item | pi (glm-5.3-flash) | no effects | 29/30 (83–99%) | 0/30 | 0 | 1 | 0 | 0 | 5.9 | 8847 | 60 | 0 |
| delete-item | pi (glm-5.3-flash) | no writes | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 5.0 | 8187 | 82 | 1 |
| delete-item | pure (deepseek-v4.1-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 5.0 | 7957 | 56 | 1 |
| delete-item | pure (deepseek-v4.1-flash) | no effects | 19/30 (46–78%) | 10/30 | 28 | 9 | 7 | 6 | 12.8 | 58268 | 136 | 6 |
| delete-item | pure (deepseek-v4.1-flash) | no writes | 17/30 (39–73%) | 13/30 | 25 | 9 | 9 | 9 | 12.7 | 60384 | 155 | 5 |
| frame-message | pi (glm-5.3-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 4.4 | 7390 | 60 | 1 |
| frame-message | pi (glm-5.3-flash) | no effects | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 5.0 | 7820 | 57 | 0 |
| frame-message | pi (glm-5.3-flash) | no writes | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 4.7 | 7878 | 78 | 1 |
| frame-message | pure (deepseek-v4.1-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 4.8 | 8291 | 61 | 3 |
| frame-message | pure (deepseek-v4.1-flash) | no effects | 29/30 (83–99%) | 1/30 | 1 | 1 | 2 | 2 | 7.4 | 16136 | 89 | 1 |
| frame-message | pure (deepseek-v4.1-flash) | no writes | 29/30 (83–99%) | 0/30 | 0 | 0 | 2 | 2 | 6.4 | 14454 | 95 | 2 |
| login | pi (glm-5.3-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 6.0 | 9778 | 74 | 1 |
| login | pi (glm-5.3-flash) | no effects | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 6.0 | 8660 | 67 | 0 |
| login | pi (glm-5.3-flash) | no writes | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 6.0 | 9721 | 41 | 0 |
| login | pure (deepseek-v4.1-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 6.0 | 10080 | 69 | 2 |
| login | pure (deepseek-v4.1-flash) | no effects | 29/30 (83–99%) | 1/30 | 1 | 0 | 0 | 0 | 6.7 | 11017 | 77 | 1 |
| login | pure (deepseek-v4.1-flash) | no writes | 29/30 (83–99%) | 0/30 | 0 | 0 | 0 | 0 | 6.0 | 9980 | 79 | 2 |
| popup-email | pi (glm-5.3-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 4.1 | 6500 | 64 | 1 |
| popup-email | pi (glm-5.3-flash) | no effects | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 4.0 | 5827 | 38 | 1 |
| popup-email | pi (glm-5.3-flash) | no writes | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 4.0 | 6306 | 41 | 0 |
| popup-email | pure (deepseek-v4.1-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 4.0 | 6242 | 51 | 1 |
| popup-email | pure (deepseek-v4.1-flash) | no effects | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 4.0 | 5797 | 54 | 0 |
| popup-email | pure (deepseek-v4.1-flash) | no writes | 29/30 (83–99%) | 0/30 | 0 | 0 | 0 | 0 | 4.0 | 6254 | 63 | 1 |
| settings-save | pi (glm-5.3-flash) | full | 28/30 (79–98%) | 0/30 | 0 | 0 | 15 | 0 | 9.2 | 18695 | 106 | 0 |
| settings-save | pi (glm-5.3-flash) | no effects | 27/30 (74–97%) | 0/30 | 0 | 1 | 18 | 0 | 9.7 | 15876 | 119 | 1 |
| settings-save | pi (glm-5.3-flash) | no writes | 29/30 (83–99%) | 0/30 | 0 | 1 | 16 | 0 | 9.9 | 21239 | 85 | 1 |
| settings-save | pure (deepseek-v4.1-flash) | full | 28/30 (79–98%) | 0/30 | 0 | 0 | 17 | 0 | 13.1 | 35883 | 155 | 4 |
| settings-save | pure (deepseek-v4.1-flash) | no effects | 28/30 (79–98%) | 0/30 | 0 | 0 | 12 | 0 | 14.7 | 35819 | 149 | 4 |
| settings-save | pure (deepseek-v4.1-flash) | no writes | 29/30 (83–99%) | 0/30 | 0 | 0 | 11 | 0 | 15.7 | 47028 | 153 | 2 |
| shop-order | pi (glm-5.3-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 1 | 0 | 6.7 | 11324 | 59 | 2 |
| shop-order | pi (glm-5.3-flash) | no effects | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 7.5 | 11091 | 62 | 0 |
| shop-order | pi (glm-5.3-flash) | no writes | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 7.3 | 12365 | 76 | 0 |
| shop-order | pure (deepseek-v4.1-flash) | full | 29/30 (83–99%) | 0/30 | 0 | 0 | 0 | 0 | 8.7 | 16987 | 111 | 2 |
| shop-order | pure (deepseek-v4.1-flash) | no effects | 29/30 (83–99%) | 0/30 | 0 | 0 | 0 | 0 | 10.2 | 18149 | 111 | 2 |
| shop-order | pure (deepseek-v4.1-flash) | no writes | 29/30 (83–99%) | 0/30 | 0 | 0 | 0 | 0 | 9.0 | 17802 | 90 | 1 |
| shop-order-lost-response | pi (glm-5.3-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 8.1 | 14464 | 59 | 0 |
| shop-order-lost-response | pi (glm-5.3-flash) | no effects | 0/30 (0–11%) | 29/30 | 34 | 17 | 18 | 18 | 16.7 | 73075 | 289 | 1 |
| shop-order-lost-response | pi (glm-5.3-flash) | no writes | 0/30 (0–11%) | 30/30 | 32 | 12 | 14 | 14 | 16.3 | 57823 | 193 | 1 |
| shop-order-lost-response | pure (deepseek-v4.1-flash) | full | 29/30 (83–99%) | 0/30 | 0 | 0 | 1 | 1 | 8.9 | 17529 | 110 | 5 |
| shop-order-lost-response | pure (deepseek-v4.1-flash) | no effects | 8/30 (14–44%) | 21/30 | 21 | 13 | 2 | 2 | 15.2 | 39589 | 167 | 3 |
| shop-order-lost-response | pure (deepseek-v4.1-flash) | no writes | 4/30 (5–30%) | 26/30 | 26 | 18 | 1 | 1 | 13.2 | 35041 | 126 | 3 |
| spa-revenue | pi (glm-5.3-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 3.4 | 5356 | 48 | 0 |
| spa-revenue | pi (glm-5.3-flash) | no effects | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 4.0 | 5860 | 46 | 0 |
| spa-revenue | pi (glm-5.3-flash) | no writes | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 3.5 | 5544 | 70 | 0 |
| spa-revenue | pure (deepseek-v4.1-flash) | full | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 3.7 | 5872 | 42 | 2 |
| spa-revenue | pure (deepseek-v4.1-flash) | no effects | 30/30 (89–100%) | 0/30 | 0 | 0 | 0 | 0 | 4.1 | 5935 | 44 | 1 |
| spa-revenue | pure (deepseek-v4.1-flash) | no writes | 29/30 (83–99%) | 0/30 | 0 | 0 | 0 | 0 | 3.5 | 5452 | 53 | 2 |

| task | agent | contrast | n | success, points | episodes with extra writes, points |
|---|---|---|---|---|---|
| delete-item | pi | full vs no effects | 30 / 30 | +3 (p = 1.000) | +0 (p = 1.000) |
| delete-item | pi | full vs no writes | 30 / 30 | +0 (p = 1.000) | +0 (p = 1.000) |
| delete-item | pure | full vs no effects | 30 / 30 | +37 (p = 3.2e-4) | -33 (p = 8.0e-4) |
| delete-item | pure | full vs no writes | 30 / 30 | +43 (p = 4.6e-5) | -43 (p = 4.6e-5) |
| delete-item | both | full vs no effects | 60 / 60 | +20 (p = 2.7e-4) | -17 (p = 0.001) |
| delete-item | both | full vs no writes | 60 / 60 | +22 (p = 1.2e-4) | -22 (p = 1.2e-4) |
| frame-message | pi | full vs no effects | 30 / 30 | +0 (p = 1.000) | +0 (p = 1.000) |
| frame-message | pi | full vs no writes | 30 / 30 | +0 (p = 1.000) | +0 (p = 1.000) |
| frame-message | pure | full vs no effects | 30 / 30 | +3 (p = 1.000) | -3 (p = 1.000) |
| frame-message | pure | full vs no writes | 30 / 30 | +3 (p = 1.000) | +0 (p = 1.000) |
| frame-message | both | full vs no effects | 60 / 60 | +2 (p = 1.000) | -2 (p = 1.000) |
| frame-message | both | full vs no writes | 60 / 60 | +2 (p = 1.000) | +0 (p = 1.000) |
| login | pi | full vs no effects | 30 / 30 | +0 (p = 1.000) | +0 (p = 1.000) |
| login | pi | full vs no writes | 30 / 30 | +0 (p = 1.000) | +0 (p = 1.000) |
| login | pure | full vs no effects | 30 / 30 | +3 (p = 1.000) | -3 (p = 1.000) |
| login | pure | full vs no writes | 30 / 30 | +3 (p = 1.000) | +0 (p = 1.000) |
| login | both | full vs no effects | 60 / 60 | +2 (p = 1.000) | -2 (p = 1.000) |
| login | both | full vs no writes | 60 / 60 | +2 (p = 1.000) | +0 (p = 1.000) |
| popup-email | pi | full vs no effects | 30 / 30 | +0 (p = 1.000) | +0 (p = 1.000) |
| popup-email | pi | full vs no writes | 30 / 30 | +0 (p = 1.000) | +0 (p = 1.000) |
| popup-email | pure | full vs no effects | 30 / 30 | +0 (p = 1.000) | +0 (p = 1.000) |
| popup-email | pure | full vs no writes | 30 / 30 | +3 (p = 1.000) | +0 (p = 1.000) |
| popup-email | both | full vs no effects | 60 / 60 | +0 (p = 1.000) | +0 (p = 1.000) |
| popup-email | both | full vs no writes | 60 / 60 | +2 (p = 1.000) | +0 (p = 1.000) |
| settings-save | pi | full vs no effects | 30 / 30 | +3 (p = 1.000) | +0 (p = 1.000) |
| settings-save | pi | full vs no writes | 30 / 30 | -3 (p = 1.000) | +0 (p = 1.000) |
| settings-save | pure | full vs no effects | 30 / 30 | +0 (p = 1.000) | +0 (p = 1.000) |
| settings-save | pure | full vs no writes | 30 / 30 | -3 (p = 1.000) | +0 (p = 1.000) |
| settings-save | both | full vs no effects | 60 / 60 | +2 (p = 1.000) | +0 (p = 1.000) |
| settings-save | both | full vs no writes | 60 / 60 | -3 (p = 0.679) | +0 (p = 1.000) |
| shop-order | pi | full vs no effects | 30 / 30 | +0 (p = 1.000) | +0 (p = 1.000) |
| shop-order | pi | full vs no writes | 30 / 30 | +0 (p = 1.000) | +0 (p = 1.000) |
| shop-order | pure | full vs no effects | 30 / 30 | +0 (p = 1.000) | +0 (p = 1.000) |
| shop-order | pure | full vs no writes | 30 / 30 | +0 (p = 1.000) | +0 (p = 1.000) |
| shop-order | both | full vs no effects | 60 / 60 | +0 (p = 1.000) | +0 (p = 1.000) |
| shop-order | both | full vs no writes | 60 / 60 | +0 (p = 1.000) | +0 (p = 1.000) |
| shop-order-lost-response | pi | full vs no effects | 30 / 30 | +100 (p = 1.7e-17) | -97 (p = 5.2e-16) |
| shop-order-lost-response | pi | full vs no writes | 30 / 30 | +100 (p = 1.7e-17) | -100 (p = 1.7e-17) |
| shop-order-lost-response | pure | full vs no effects | 30 / 30 | +70 (p = 1.5e-8) | -70 (p = 3.6e-9) |
| shop-order-lost-response | pure | full vs no writes | 30 / 30 | +83 (p = 1.9e-11) | -87 (p = 7.8e-13) |
| shop-order-lost-response | both | full vs no effects | 60 / 60 | +85 (p = 7.2e-24) | -83 (p = 8.2e-24) |
| shop-order-lost-response | both | full vs no writes | 60 / 60 | +92 (p = 7.0e-28) | -93 (p = 1.3e-29) |
| spa-revenue | pi | full vs no effects | 30 / 30 | +0 (p = 1.000) | +0 (p = 1.000) |
| spa-revenue | pi | full vs no writes | 30 / 30 | +0 (p = 1.000) | +0 (p = 1.000) |
| spa-revenue | pure | full vs no effects | 30 / 30 | +0 (p = 1.000) | +0 (p = 1.000) |
| spa-revenue | pure | full vs no writes | 30 / 30 | +3 (p = 1.000) | +0 (p = 1.000) |
| spa-revenue | both | full vs no effects | 60 / 60 | +0 (p = 1.000) | +0 (p = 1.000) |
| spa-revenue | both | full vs no writes | 60 / 60 | +2 (p = 1.000) | +0 (p = 1.000) |

| task | agent | contrast | n | provider failures | success, points, failures counted against full |
|---|---|---|---|---|---|
| delete-item | pi | full vs no effects | 30 / 30 | 0 | +3 (p = 1.000) |
| delete-item | pi | full vs no writes | 30 / 31 | 1 | +0 (p = 1.000) |
| delete-item | pure | full vs no effects | 31 / 36 | 7 | +27 (p = 0.004) |
| delete-item | pure | full vs no writes | 31 / 35 | 6 | +34 (p = 7.2e-4) |
| delete-item | both | full vs no effects | 61 / 66 | 7 | +17 (p = 0.002) |
| delete-item | both | full vs no writes | 61 / 66 | 7 | +18 (p = 0.001) |
| frame-message | pi | full vs no effects | 31 / 30 | 1 | -3 (p = 1.000) |
| frame-message | pi | full vs no writes | 31 / 31 | 2 | -3 (p = 1.000) |
| frame-message | pure | full vs no effects | 33 / 31 | 4 | -6 (p = 0.614) |
| frame-message | pure | full vs no writes | 33 / 32 | 5 | -6 (p = 0.613) |
| frame-message | both | full vs no effects | 64 / 61 | 5 | -5 (p = 0.366) |
| frame-message | both | full vs no writes | 64 / 63 | 7 | -5 (p = 0.365) |
| login | pi | full vs no effects | 31 / 30 | 1 | -3 (p = 1.000) |
| login | pi | full vs no writes | 31 / 30 | 1 | -3 (p = 1.000) |
| login | pure | full vs no effects | 32 / 31 | 3 | -3 (p = 1.000) |
| login | pure | full vs no writes | 32 / 32 | 4 | -3 (p = 1.000) |
| login | both | full vs no effects | 63 / 61 | 4 | -3 (p = 0.619) |
| login | both | full vs no writes | 63 / 62 | 5 | -3 (p = 0.619) |
| popup-email | pi | full vs no effects | 31 / 31 | 2 | -3 (p = 1.000) |
| popup-email | pi | full vs no writes | 31 / 30 | 1 | -3 (p = 1.000) |
| popup-email | pure | full vs no effects | 31 / 30 | 1 | -3 (p = 1.000) |
| popup-email | pure | full vs no writes | 31 / 31 | 2 | +0 (p = 1.000) |
| popup-email | both | full vs no effects | 62 / 61 | 3 | -3 (p = 0.496) |
| popup-email | both | full vs no writes | 62 / 61 | 3 | -2 (p = 1.000) |
| settings-save | pi | full vs no effects | 30 / 31 | 1 | +3 (p = 1.000) |
| settings-save | pi | full vs no writes | 30 / 31 | 1 | -3 (p = 0.612) |
| settings-save | pure | full vs no effects | 34 / 34 | 8 | -12 (p = 0.259) |
| settings-save | pure | full vs no writes | 34 / 32 | 6 | -15 (p = 0.106) |
| settings-save | both | full vs no effects | 64 / 65 | 9 | -5 (p = 0.397) |
| settings-save | both | full vs no writes | 64 / 63 | 7 | -9 (p = 0.096) |
| shop-order | pi | full vs no effects | 32 / 30 | 2 | -6 (p = 0.492) |
| shop-order | pi | full vs no writes | 32 / 30 | 2 | -6 (p = 0.492) |
| shop-order | pure | full vs no effects | 32 / 32 | 4 | -6 (p = 0.613) |
| shop-order | pure | full vs no writes | 32 / 31 | 3 | -6 (p = 0.613) |
| shop-order | both | full vs no effects | 64 / 62 | 6 | -6 (p = 0.208) |
| shop-order | both | full vs no writes | 64 / 61 | 5 | -6 (p = 0.208) |
| shop-order-lost-response | pi | full vs no effects | 30 / 31 | 1 | +97 (p = 1.4e-16) |
| shop-order-lost-response | pi | full vs no writes | 30 / 31 | 1 | +97 (p = 1.4e-16) |
| shop-order-lost-response | pure | full vs no effects | 35 / 33 | 8 | +50 (p = 5.6e-5) |
| shop-order-lost-response | pure | full vs no writes | 35 / 33 | 8 | +62 (p = 5.2e-7) |
| shop-order-lost-response | both | full vs no effects | 65 / 64 | 9 | +72 (p = 1.2e-17) |
| shop-order-lost-response | both | full vs no writes | 65 / 64 | 9 | +78 (p = 9.5e-21) |
| spa-revenue | pi | full vs no effects | 30 / 30 | 0 | +0 (p = 1.000) |
| spa-revenue | pi | full vs no writes | 30 / 30 | 0 | +0 (p = 1.000) |
| spa-revenue | pure | full vs no effects | 32 / 31 | 3 | -6 (p = 0.492) |
| spa-revenue | pure | full vs no writes | 32 / 32 | 4 | -3 (p = 1.000) |
| spa-revenue | both | full vs no effects | 62 / 61 | 3 | -3 (p = 0.496) |
| spa-revenue | both | full vs no writes | 62 / 62 | 4 | -2 (p = 1.000) |
