# Architecture

pure-browser lets a local agent use a Chrome browser. The agent runs commands (`open`, `snapshot`, `click e12`,
`fill e5 …`); pure-browser runs them with real input and reports, for every action, **what it did to the page**:
whether it was applied, what navigated, which state-changing requests the page sent and how the server answered, which
pages and dialogs opened, and what changed on screen.

This file is the map. The rules for changing the code are in [AGENTS.md](AGENTS.md).

## Packages

| Package | What it is |
|---|---|
| `protocol` | Types and constants shared by everyone: the outcome model, error codes, action reports, the extension wire format. No code that does I/O. |
| `driver` | Everything that talks to Chrome: transports, pages, frames, the network log, snapshots and refs, actions, observations, launching Chrome. A library with no CLI. |
| `routines` | What was done or shown once on a website, kept in a file, repeated, and better with every run; and the teacher that watches a user. A library with no CLI. |
| `cli` | The `pure-browser` command: one command registry served three ways (command line, a per-session daemon, an MCP server on stdio). |
| `extension` | The Chrome extension: a thin relay from the host to `chrome.debugger`, for tabs the host opened. No browser logic. |
| `bench` | Evaluation: fixture sites with known hazards, a fault-injecting proxy, tasks, agent adapters (pi, pure) and scoring against server-side truth. |

## Dependency rule

| Package | May import |
|---|---|
| `protocol` | nothing of ours |
| `driver` | `protocol` |
| `routines` | `driver`, `protocol` |
| `cli` | `routines`, `driver`, `protocol` |
| `extension` | `protocol` |
| `bench` | `driver`, `protocol` |

- `scripts/check-deps.mjs` reads this table and fails CI on any import it does not allow, on deep imports
  (`@pure-browser/driver/src/...`) and on relative paths that leave a package.
- `extension` imports `protocol` for types only: the service worker ships without a bundler, so its few run-time
  constants are copied into `extension/src/wire.ts` and a test fails when the copies drift.
- Third-party run-time dependencies: `ws` in `driver` (the extension needs a WebSocket server; Node has only a
  client). Nothing else.

## How a command flows

```
agent ──shell──▶ pure-browser click e12 ──HTTP+token──▶ daemon (one per session)
                                                    │  Session: order, lazy connection
                                                    ▼
                                              driver: act(page, steps)
                                                    │  prepare → dispatch → settle → report
                                                    ▼
                                              Transport ──▶ Chrome
                                   (CdpTransport: launched Chrome / DevTools port,
                                    ExtensionTransport: the user's Chrome via the extension)
```

1. **CLI** parses the words against the command's declared parameters, finds or starts the session daemon
   (`~/.pure-browser/daemon-<session>.json`), and posts the command.
2. **Daemon** validates the arguments again (the MCP path arrives as JSON), runs one command at a time per page, and
   answers with text for the model, JSON data, and an optional image. A command that names a page waits for that page
   only. Commands that name none also run in the order they came. `status`, `tabs` and `close <page>` wait for nothing,
   so they work beside a stuck page.
   A caller cancels a command by closing its request: an MCP `notifications/cancelled`, or a CLI that is stopped. A
   command that has sent no input yet ends at once and changes nothing. Input that has begun is completed, so that no
   button stays down, and the waiting after it is cut to half a second. Nobody reads that answer, so the next answer of
   the session carries its report.
3. **Driver** runs actions through `act()`, which decides the outcome (below).
4. **Transport** carries DevTools commands and events. Everything above it is written once for both adapters. Every
   call has a time limit (`CALL_MS`, 15 s; 25 s for a navigation or a script) and is sent once.

## The outcome contract

Every action is two steps, `prepare` and `dispatch`, and `dispatch` calls `markDispatched()` immediately before
the first input that can change the page.

| When it fails | Outcome | Retry |
|---|---|---|
| During `prepare` (bad ref, covered element, disabled field, stale document, no answer in time) | `not_applied` | safe |
| In `dispatch` before `markDispatched()` | `not_applied` | safe |
| In a page script that checks before it mutates (option not found, not editable) | `not_applied` | safe |
| Cancelled before `markDispatched()` | `not_applied` | safe |
| After `markDispatched()` (connection lost, page crashed, no answer in time, script threw) | `unknown`, with the effects seen so far | check the page first |
| It returned | `applied`, with effects; `settled: false` when the page was still busy at the budget | — |
| It returned, but a read-back after settling differs or fails | `applied`, with effects and a `warning`; the report leads with `check`, not `ok` | look at the page |

`unknown` is never rounded to a guess. An agent that sees `unknown` and a `write:` line knows the server may
already have the order.

## Effects

`NetworkLog` records every request of a page's sessions (root and out-of-process frames). An action marks the log
before dispatch and reports what started after the mark:

- `writes`: requests other than GET/HEAD/OPTIONS, with final status or failure. Form POST navigations count.
  A redirected write is reported with the redirect as its answer (`POST /orders -> 303`), apart from the page it leads to.
  Beacons (`navigator.sendBeacon`, `<a ping>`) are marked `beacon` and printed as `beacon:` lines without advice:
  on real sites they are analytics fired by the page itself, and an agent must not take one for its own write.
- `navigation`: `new_document` (refs are now stale) or `same_document` (pushState, hash).
- `opened`: pages opened by this page (popups are adopted and become current).
- `dialog`: an alert/confirm/prompt that opened. Input commands stop waiting as soon as one opens, because Chrome
  does not answer them until the dialog closes.
- The CLI adds **page changes**: a diff of the accessibility snapshot against the last one, when the document is
  the same. The whole page is compared, however many lines of a snapshot were shown. When the page cannot be read after
  the action, the report says so. A validation message that appears after a click is in the click's own report.

Settling waits for the main document's DOMContentLoaded and for no busy request for 400 ms, within a budget (3 s
for actions, 10 s for navigation). Streams, images, media, fonts, beacons and prefetches never count as busy, nor
does a request older than 8 s; they are still logged and reported. The load event is not awaited: on real sites it
waits for every image, which an agent does not need.

## Pages, frames and refs

- A `Page` is one tab: a root session plus a child session per out-of-process iframe (`Target.setAutoAttach` with
  `flatten`). Same-process iframes are reached from the root session.
- Every new main-frame document increments the page's **epoch**. A ref (`e12`) names one DOM node in one session for
  one epoch; on a new document all refs are dropped and old ones fail with `STALE_REF`. Ref numbers are shared by the
  pages of a pure-browser session and never reused, so an old ref is refused even after a new snapshot. Within an
  epoch a node keeps its ref across snapshots, so snapshots can be diffed.
- A ref dies with its document. `elements.ts` describes the element behind it by role, name, the named parts around it, a
  text beside it and its test id or id, and finds exactly one or none by that in a later reading. It uses no position.
  Snapshots and descriptions start from the same reading of all frames (`frames.ts`).
- `watch.ts` tells what a user does in a page. A script in an isolated world hears it before the page and halts the page
  (`debugger`), so that the element is described while it is still there. Chrome drops input that comes during a halt. So
  the tree is read ahead, whenever the page has been quiet for 100 ms, and a text is told through a binding of that world,
  without a halt; `watchscript.ts` is that script. Only trusted
  events of one origin count. It works through both transports, and nothing uses it but `pure-browser teach`.
- Every page has focus emulation on, so that its tab counts as visible and focused while another one is in front. Chrome
  hardly draws a hidden tab: a mouse move then waits five seconds, and input for a cross-site frame goes to the outer page.
- Click points come from a hit test in the page (`pagescripts.ts`): the point must reach the element itself, or a
  non-interactive descendant, through shadow roots. Covered elements fail with `TARGET_BLOCKED` naming the cover.
  Points are translated through same-process frames in the page and through out-of-process frame owners on the
  host.

## Routines

The design is in [docs/ROUTINES.md](docs/ROUTINES.md). `packages/routines` does the work, for any program; what a caller may open
and read is given to it. The files in `packages/cli/src/routine` are the input and output of the command line:

| File | Its one job |
|---|---|
| `record` | Records what an action was asked to do, on which element, and what it caused. In memory, for each session. |
| `routine`, `slot` | What a routine is, and how records become one; texts with parameters in them. |
| `secrets`, `risk` | What must not be kept; what may be impossible to undo. Both by words, so both are guesses on the careful side. |
| `run`, `replay`, `perform` | What a run is given and gives back; repeats a plan step by step, each through the same actions as a command. A step with a comment is left to the caller. |
| `improve` | What the runs change in a routine, and the way back. |
| `file`, `store` | One file for each routine in `~/.pure-browser/routines`; what can be done with them. A change reads and writes the file under a lock file, since several sessions share the folder. A run holds no lock: it learns only when the version that it ran is still the one to run. |
| `teacher`, `words` | Turns what a user does into records; a step in words. |
| cli: `lesson`, `terminal` | `pure-browser teach`: talks to the user while the teacher watches. In a process and with a browser connection of its own; neither the daemon nor the MCP server can start it. |
| cli: `command`, `report` | The `routine` command, and its words. |

Every action that goes through the registry is recorded, so a routine can be made after the fact. `eval` is not recorded.
A file is data from outside: it is checked when it is read, and names are judged again when it runs.

## Reaching Chrome

| Mode | Transport | When |
|---|---|---|
| `launch` / `headed` | `CdpTransport` to a Chrome pure-browser starts with a temporary profile | CI, evaluation, agents kept away from the user's profile |
| `cdp:<url>` | `CdpTransport` to an existing DevTools endpoint | a browser someone else started with a debugging port |
| `kind: "transport"` (library only) | what the caller brings | a program with a browser of its own; it lends tabs with `Browser.adoptPage` |
| `extension` | `ExtensionTransport`; the extension connects out to the host on `127.0.0.1:47290-47297` | the user's own Chrome with its logins |

Since Chrome 136 the default profile ignores `--remote-debugging-port`, so the extension is the way into the user's
daily browser. It opens agent tabs in a named tab group, attaches `chrome.debugger` only to those tabs and the popups
they open, and detaches from all of them when the host goes away. The host accepts only sockets whose `Origin` is the
pure-browser extension, and both ends prove that they hold the pairing token that `pure-browser extension` put in the
extension's folder (`proofText` in `protocol`; see SECURITY.md). Chrome's `openerTabId` is the tab in front, not the
tab whose page opened a popup, so the relay goes by the page's DevTools events instead.

## Future paths, kept open on purpose

- **More transports** (a remote browser, Firefox via WebDriver BiDi) implement `Transport`; nothing above it changes.
- **Effects are a list of observers** on one action window. Download and storage effects fit the same shape.
- **The command registry** is the one place a command is declared; a new front end (HTTP API, another RPC) reuses it.
- **Wire protocol versioning**: `WIRE_PROTOCOL` is checked in the hello; bump it for incompatible changes.
