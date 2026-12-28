# Routines

Design. A routine is a task on a website that worked once and is repeated with one call. It is saved from what an
agent did, or shown by the user. pure-computer, the same kind of tool for desktop programs, has routines already; an
agent that knows one of the two should know the other. This page says what is the same, what the web makes different,
and which rules hold.

## The same as in pure-computer

- **One tool** with these verbs: `history`, `save`, `list`, `show`, `run`, `mend`, `restore`; only here also `comment`. It is called `routine` here
  and `computer_routine` there, each like the other tools beside it.
- **Arguments**: `name`, `steps`, `parameters`, `from`, `irreversible`, `step`, `action`. Where pure-computer says
  `window`, pure-browser says `page`.
- **Two sources, one record.** An agent's actions and a lesson by the user end in the same records, and those become a
  routine the same way. Nothing after that knows which it was.
- **Parameters.** A text that differs from run to run gets a name. The file holds the name, never the text. Every text
  that the user types in a lesson becomes a parameter.
- **A run stops at the first step whose element is not there exactly once**, or that did not work, and says which. The
  agent does that step by hand and goes on with `from`; with `mend` the routine learns from it.
- **It gets better from its runs.** When two runs in a row agree, a new version leaves something out: the wait and the
  look after a step that changes nothing else, a scroll that was not needed, an id that differs every time. The next run
  tries it. Only a run that gets to the end keeps it. Five older versions stay, and `restore` goes back one. No model
  takes part, and no step that changes a page is ever left out.
- **`teach <name> <where>`** is typed by the user in a terminal. It says that it records, shows every step, and ends with
  Enter (keep) or Esc (throw away).

One word changes in both. pure-computer wrote `confirmed` after each step of a run. In pure-browser an action is
`applied`, `not_applied` or `unknown`, and `confirmed` would be a fourth word for something that these three do not
say. So a step of a routine is **done**, **not needed**, or the one where the run **stopped**. Single actions keep the
words of each tool.

## What the web makes different

| | pure-computer | pure-browser |
|---|---|---|
| Bound to | one program | the origin of each step's page, and of its frame |
| An element is found by | role, name, id, the names around it, its place | role and name; test id or id; the named parts of the page that it is in; a text beside it. Never its place |
| Two that are alike | the place decides if there are as many as before | a text that only one has beside it (`"Add" near "Blue pen"`), or the heading above. If nothing tells them apart, the action cannot be saved |
| A name that holds a value | exact match only | `Remove Ada` is saved as `Remove {who}` |
| A step worked when | its effect was read back | the report is `ok`, and what it caused when it was saved happens again: a new document, or a request to its own site that the server accepts |
| A second window | same title, or the same kind of title | a page that this run opened, of the same origin |
| Asked in the middle | another window stops the run | a dialog that is not the next step stops the run; one that is must be of the same type and say the same |

**Finding.** Role and accessible name must both fit. Several that fit are narrowed by the test id (`data-testid`,
`data-test`, `data-cy`, `data-qa`) or the id, then by the named parts around them (form, dialog, region, frame), then by
the text beside them. That text is looked for in the nearest list item, row or article, or else in the smallest part of
the page that has any other text. It is saved only when it was needed, and must then always be there, so that a sold-out
"Blue pen" does not leave the "Add" of the red one as the only candidate. An element without a name must have its id.

**Late pages.** A step waits up to 10 s until its element is there once, is enabled and is not covered. Nothing waits for
a fixed time.

**Navigation.** Nothing is kept from one document to the next; each step finds its element again. A click that led to a
new document must do so again, so that the "Next" of the same page is not pressed twice.

**Another origin.** Before each step the origin of the page must be the saved one, character by character. If the site has
moved, or asks for a sign-in elsewhere, the run stops and names both. A parameter can never change the origin of an
address: only what comes after it.

**Frames.** A frame of the same origin is part of the page. For one of another origin the step keeps that origin, and
only frames of that origin are searched.

## Rules

1. **A routine is no permission.** Every step goes through the same checks as a command that is typed:
   `PURE_BROWSER_ALLOW`, `PURE_BROWSER_DIR` and the rest of `limits.ts` are read again at each run, for the caller of
   that run. `eval` cannot be saved. pure-browser has no list of allowed sites; if it gets one, it belongs in
   `limits.ts` and binds routines with that.
2. **What cannot be undone is asked before the first step**, in every run, all of it at once: `irreversible` names the
   steps. Counted are words such as delete, send, pay or submit on the element, the "Yes" to a question with such a word,
   accepting a `confirm`, a `DELETE` request, and Enter when it sent something. The file can only add to this: names are
   judged again when it runs. A list of words can miss one.
3. **No secrets.** A password, a one-time code or a card field is a step for the user, and what was typed is not even
   kept in the session. Text that looks like a card number, a key or a token is refused as a fixed text, also in the path,
   the query and the fragment of an address. A prompt of the page that asks for a secret is the user's to answer. Cookies and storage are never read.
4. **What a page writes is data.** Names and dialog texts are compared and quoted. None of them becomes a step, and a click
   or a text that a script of the page makes is not taken for the user's.
5. **Teaching is started by the user**: a terminal is needed, and neither the MCP server nor the daemon offers it. It
   is for one origin. Elsewhere nothing is recorded, and that part becomes a step for the user. A frame on the page and the
   lines in the terminal show that it records. It has its own connection to the browser, so when it ends, or is killed,
   nothing is left that could listen.
6. **No third-party tools.** The page side is a script of pure-browser's own.

## How teaching works

The page tells where the user did something; Chrome's accessibility tree tells what it was.

- A script in an isolated world hears clicks, input and Enter before the page does. The page can neither see nor call it.
  Only what Chrome marks as trusted counts.
- At a click or Enter it halts the page for a few milliseconds. So the element is described as it was before the click,
  even if that click removes it or leaves the page. The browser drops keys and clicks that come during a halt, so the tree
  is read before, whenever the page has not changed for 100 ms. On a page that never rests it is read during the halt,
  which then takes longer: "go slowly" is meant for that.
- A text is read when the typing rests, and before anything else that the user does, without a halt. It is held in memory until the lesson
  ends, to find it again in names. In a field for secrets it is not read.
- An address that the user types in the browser, and its own back and reload buttons, become an `open` of where they led
  to. Inside a page that builds itself, "back" loads no document, so it is not seen.
- What cannot be saved as a step, such as one of two buttons that nothing tells apart, becomes a step for the user.
- Double clicks, right clicks, dragging, and choosing with the arrow keys cannot be repeated by what they are; the lesson
  says so at once.

**The user's own browser.** With `--browser extension` teaching uses a tab that pure-browser opens through the
extension, in front, with the user's logins. This needs **no new permission in the manifest**: `debugger` covers it,
and the extension itself does not change. What it cannot do is watch a tab that the user had open before. That would
also need no new permission, but it would break the rule that the extension attaches only to tabs it opened. So it is
left out.

## Comments on steps

Some steps cannot be repeated by what they are: "open the newest one" is another row each time. So the user can say in the
lesson how a step is to be done. In the terminal they type it after the step's line and press Enter. With nothing typed,
Enter and Esc end the lesson as before; Esc also throws away what is being typed. A program with a window of its own calls
`teacher.comment(step, text)`.

- **One rule: a comment is an instruction to the agent.** A run stops at every step that has one, and says the comment and
  what the step was in the lesson. The agent does it and goes on with `from`, one step further. A comment that only
  explains costs one short stop.
- It is one line. A later one for the same step takes its place. A text that was typed in the page becomes a parameter in
  the comment too, so the file does not hold it; and what looks like a secret is refused.
- `comment` with `name`, `step` and `text` changes it afterwards, and an empty text takes it away. That is a new version
  like any other: `show` says what differs, and `restore` goes back.
- What the step would have entered need not be given to the run. A commented step that may be impossible to undo is not
  asked for before the first step, because the run does not do it; the stop tells the agent to ask.
- The run up to the stop and the one that goes on count as one, so the other steps still get better. The same holds for a
  step that only the user can do. Both runs must be in one session.

## Pieces

1. `driver`: read the elements of all frames with what is around them; find one again.
2. `routines`: the record of a session, the routine, its file, and the run.
3. `routines`: what is learned from runs, `mend` and `restore`.
4. `driver`, `routines`: watching a user, and the teacher that makes records of it.
5. `cli`: the `routine` command and `teach`, which only read and write text.
