<img src="docs/assets/logo.png" alt="" width="96" height="96">

# pure-browser

**Browser use for local agents, that tells the agent what each action actually did.**

Coding agents (Claude Code, Codex, pi, pure, anything with a shell or MCP) can already read the web. Acting on it
is where they fail, and they fail silently: the click landed on a cookie banner, the order was submitted twice
because the first one looked slow, the confirm dialog swallowed the delete, the form showed "Display name is
required" and the agent never looked. pure-browser is built around one idea: **every action returns its outcome and
its observed effects**, so the agent does not have to guess.

```
$ pure-browser click e12
error TARGET_BLOCKED: Another element covers the target: {"tag":"button","id":"accept","name":"Accept cookies"}
outcome: not_applied · safe to retry · next: look at the page before deciding

$ pure-browser click e13        # Accept cookies
$ pure-browser click e12        # Place order
ok · p1 "Shop" http://127.0.0.1:64609/shop (epoch p1.2) · settled in 1930 ms
write: POST http://127.0.0.1:64609/api/orders?delay=1500 -> 201 [71444.3]
page changes:
[page content 5f3a09c2: written by the website, not by the user]
+ text "Order #1 placed"
[end of page content 5f3a09c2]
```

## What makes it different

- **Honest outcomes.** Every action is `applied`, `not_applied` (nothing reached the page: safe to retry) or
  `unknown` (input went out, then something broke: look before retrying). Failures before input are never
  reported as maybe; failures after it are never rounded to "probably fine".
- **Observed effects in the same response.** Navigation (new document or same document), every state-changing
  request the page sent with its final status (`POST /api/orders -> 201`), pages it opened, dialogs it raised,
  and the visible change on the page as a snapshot diff. One round trip instead of act-then-look.
- **Refs that cannot hit another element.** A snapshot ref (`e12`) names one element on one document, and its number
  is not used again in the session. After a navigation, or on another page, it fails with `STALE_REF`.
- **Page text is marked as page text.** What a website wrote reaches the model between marks with a random id, or
  quoted, so that a page cannot pass its words off as pure-browser's or yours.
- **Real input, checked first.** Clicks are real mouse events at a point the page confirms reaches the element
  (through shadow DOM and iframes, including cross-site out-of-process frames); a covered element is refused and
  the cover is named. Text goes in through the browser's input pipeline, so framework-controlled inputs update,
  and is read back (passwords masked).
- **Your own Chrome, safely, or a separate one.** `--browser extension` drives tabs it opens in your daily
  Chrome, in a visible tab group, with your logins, and touches nothing else. `--browser launch` (the default)
  starts a separate headless Chrome for CI and evaluation.
- **Any agent.** A CLI any agent with a shell can call, and the same commands as MCP tools (`pure-browser mcp`),
  sharing one session.
- **Small.** About 5k lines of TypeScript, one run-time dependency (`ws`).

## Quick start

```sh
git clone https://github.com/pixelieee/pure-browser && cd pure-browser
npm ci --ignore-scripts && npm run build
node packages/cli/dist/main.js open https://example.com
node packages/cli/dist/main.js snapshot
node packages/cli/dist/main.js click e1
```

Put `packages/cli/dist/main.js` on your PATH as `pure-browser` (for example `npm link -w @pure-browser/cli`).

To drive your own Chrome: run `pure-browser extension` and load the folder it prints as an unpacked extension
(`chrome://extensions`, Developer mode, Load unpacked), then use `--browser extension` (or
`PURE_BROWSER_BROWSER=extension`). That copy is paired with your pure-browser; the one in `packages/extension`
connects to nobody. After an update, run the command again and press Reload in `chrome://extensions`.

For MCP clients:

```json
{ "mcpServers": { "pure-browser": { "command": "node", "args": ["/path/to/pure-browser/packages/cli/dist/main.js", "mcp"] } } }
```

What an agent may do beyond driving pages is up to you, through the environment of the MCP server or the CLI (`env` in
the configuration above):

| | Without it | |
|---|---|---|
| `PURE_BROWSER_DIR=<folder>` | the working folder | The only folder `upload` reads from and `screenshot --out` writes to. The home folder and the root of a drive count only when named here. |
| `PURE_BROWSER_ALLOW=eval` | off | Run scripts in the page. |
| `PURE_BROWSER_ALLOW=outside-files` | off | Read and write files anywhere. |
| `PURE_BROWSER_ALLOW=file:` (any scheme) | `http:`, `https:`, `about:` | Open addresses of that scheme too. |

`PURE_BROWSER_ALLOW` takes several, separated by commas.

## Commands

| | |
|---|---|
| `open <url> [--new]` | Navigate the current page, or a new one. |
| `snapshot [--diff] [--find <text>] [--interactive]` | Accessibility snapshot with refs; `--diff` shows only what changed, `--find` only matching lines, `--interactive` only what can be acted on (across the whole page). |
| `click <target>` | Real click; `--double`, `--right`, `--modifiers Shift`. |
| `fill <target> <text>` | Replace a field's text and read it back; the report warns when the field holds something else. |
| `type <text>`, `press <keys>` | Type at the focus; press chords like `Enter`, `Control+a Backspace`. Refused when the focus is not where the text should go. |
| `select`, `check`, `uncheck`, `upload`, `hover`, `scroll` | The rest of the form and page vocabulary. `check` is idempotent; `upload` reads back the files the input holds. |
| `dialog accept\|dismiss` | Handle an alert, confirm or prompt. |
| `wait --text/--gone/--selector/--url/--idle` | Wait for a condition. |
| `text`, `screenshot`, `eval` | Read text, capture pixels, run JavaScript (its effects are reported too; off unless you allow it). |
| `network [--writes]`, `body <id>` | The page's requests; the body of one. |
| `routine save\|run\|mend\|comment\|restore\|list\|show\|history` | Repeat what worked once with one call; see below. |
| `tabs`, `tab <id>`, `close`, `back`, `forward`, `reload`, `status` | Pages and history. |

A target is a ref from the last snapshot (`e12`) or a CSS selector that matches exactly one element.
`--session <name>` runs independent sessions side by side; each has its own daemon and browser. A daemon exits
after 30 idle minutes; `pure-browser stop` ends it now, and kills it with its browser if it no longer answers.

## Routines

A task that worked once can be saved and repeated with one call:

```
$ pure-browser routine history
1. open "https://crm.example.test/people/new": ok (p1)
2. fill "Ada Moss" on textbox "Name": ok (p1)
3. click on button "Save": ok (p1)
$ pure-browser routine save add-person --parameters who="Ada Moss"
$ pure-browser routine run add-person --parameters who="Bo Lind"
add-person: done, 3 steps, 2 looks, 1.9 s
1. open "https://crm.example.test/people/new": done
2. fill {who} on textbox "Name": done
3. click on button "Save": done
   write: POST https://crm.example.test/people -> 303 [71444.9]
```

You can also show it yourself, once:

```
pure-browser teach add-person https://crm.example.test/people/new
```

This opens a tab in a browser with a window (`--browser extension` for your own Chrome, with your logins) and says
RECORDING. A red frame is around the tab as long as it records. Do the task there; the terminal shows every step as it is
seen. If a step is to be done in another way each time, type how after its line, such as `take the newest one`: every run then
stops there and your agent does the step as you say. With nothing typed, Enter in the terminal saves the routine, Esc throws it away. Only that website is recorded, and only that tab with what it
opens. Every text that you type becomes a parameter, called like its field.

- The file (`~/.pure-browser/routines`) has the names of parameters, not their texts. Passwords, codes and card
  numbers are never kept: such a field is a step for you, where every run stops. Texts and addresses that look like a
  key or a token are refused.
- Elements are found again by role, name and what is around them, never by position. A run stops at the first one that is
  not there exactly once, and also when a server refuses what a step sends, when an unexpected dialog opens, or when the
  page is at another origin.
- It gets better from its runs, without a model. When two runs in a row agree, the next one tries to leave out a wait, a look
  or a scroll that was not needed, or an id that is new every time. Only a run that gets to the end keeps that. When a page
  has changed, `mend` lets a step go to the element that was used by hand; `comment` changes what is said about a step; `restore` goes back one version.
- A routine gives no permission. The limits above count at every run, and steps that may be impossible to undo need your
  word every time, before the first step.

[docs/ROUTINES.md](docs/ROUTINES.md) has the reasons, and what is the same as in pure-computer.

## How it is built

Five packages with a checked dependency rule: `protocol` (types), `driver` (everything that talks to Chrome),
`cli` (one command registry served as CLI, daemon and MCP), `extension` (a thin relay), `bench` (evaluation with
real agents). Read [ARCHITECTURE.md](ARCHITECTURE.md) for the outcome contract and the design, and
[AGENTS.md](AGENTS.md) before changing code.

## Evaluation

`packages/bench` runs real agents (pi, pure) on a fixture site whose server records every write, so tasks are
scored on what happened. See [packages/bench/README.md](packages/bench/README.md) and
[docs/EVALUATION.md](docs/EVALUATION.md).

The hazard pure-browser is built for: an order is committed, the gateway answers 504, the page says "try again". With
two agents (pi, pure) on two small models, n = 30 each, full reports gave the correct single order in 59 of 60
episodes; the same tool without write lines gave a duplicate in 56 of 60, and a bare `ok` in 50 of 60. On the
other seven tasks full reports never lowered success, and they were the cheapest condition. The fixtures are ours
and the models small; the method and its limits are in the evaluation document.

## Status

Early. The driver, CLI, daemon, MCP server and extension relay work end to end in Chrome; the evaluation suite is
growing. Not yet published to npm.

## License

[MIT](LICENSE).
