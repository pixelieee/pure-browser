# Changelog

## 0.1.0 (unreleased)

- First version. See the repository README.
- `upload` reads back the names and sizes of the files the input holds, and the snapshot shows a file input as
  `file "Label"` with its chosen file as value=. Agents in the evaluation listed the directory before uploading in
  about half of the settings-save episodes; the read-back answers what they were checking.
- A report leads with `check` and a `warning:` line, not with `ok`, when the input went in but the page does not hold what
  was asked for.
- A stuck page no longer blocks the session. Commands run one at a time per page, not per session, and `status`,
  `tabs` and `close <page>` wait for nothing.
- An MCP cancellation (`notifications/cancelled`) stops the command, as does ending the CLI while it runs. A command that
  had sent no input changes nothing. When input had gone in, the next answer of the session carries the report of the
  cancelled command.
- `pure-browser extension` writes a copy of the extension to `~/.pure-browser/extension`, paired with this
  pure-browser, and prints that folder. Load it in place of the folder in the repository.
- Text that a page wrote is marked as page content in snapshots, `text`, `body`, script results and page changes. The data
  of `--json` is unchanged.
- Breaking: `eval` is off, `open` takes only `http`, `https` and `about` addresses, and `upload` and
  `screenshot --out` are limited to the working folder. `PURE_BROWSER_ALLOW` and `PURE_BROWSER_DIR` change that.
  Relative paths start in the caller's folder; they used to start where the daemon had been started.
- `routine` saves what was done in a session and repeats it with other values: `history`, `save`, `list`, `show`, `run`. A
  run stops at the first element that is not there exactly once and at the first step that does not work, and asks for the
  user's word before the first step when one may be impossible to undo.
- A routine learns from its runs: waits, looks and scrolls that were not needed are left out, and so are ids that are new
  every time. `routine mend` teaches a step the element that was used by hand, `routine restore` goes back one version.
- `pure-browser teach <name> <url>` makes a routine of what the user does once in a tab. It is typed at a terminal,
  shows that it records, and ends there.
- The user can type a comment after the line of a step, such as "take the newest one". Every run then stops at that step, and
  the agent does it as the comment says. `routine comment` changes a comment or takes it away.
- Breaking: webhand is called pure-browser now: the command, the packages, the MCP server, `PURE_BROWSER_*` instead of
  `WEBHAND_*`, and `~/.pure-browser` instead of `~/.webhand`. Nothing looks for the old names. To do once, if webhand was
  used here: `webhand stop`; rename `~/.webhand` to `~/.pure-browser`, which keeps the routines and the pairing; rename the
  variables and the MCP entry; `pure-browser extension`, and load the folder that it prints in chrome://extensions.
- An action reports a change anywhere on the page, not only in the first 500 lines of the snapshot, and says so when the
  page could not be read after it.
- A routine that is restored, mended or saved while a run of it goes on keeps that change, also when it comes from another
  session. The end of the run used to write the old file back.
- `close` lets go of a tab that was lent to the session, and says so, instead of closing it.
- The MCP server answers a line that is JSON but no request (`null`, a number, a list) with an error. `null` ended it
  before, and the others got no answer.
