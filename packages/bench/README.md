# @webhand/bench

Evaluates webhand with real agents. A fixture site with the hazards browser agents trip on (covered buttons, slow
writes, confirm dialogs, cross-site iframes, popups, client-side routing, validation after submit) records every
write on the server, so a task is scored on what happened, not on what the agent says happened.

```
node packages/bench/dist/main.js serve                 # the fixture site
node packages/bench/dist/main.js run --agent pi        # run the tasks with an agent (needs ARK_API_KEY)
```
