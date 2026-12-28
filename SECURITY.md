# Security

pure-browser drives a browser on behalf of an agent. In `extension` mode that browser is the user's own, with their
logins, so the boundaries below matter.

## Boundaries

- **Daemon.** Listens on `127.0.0.1` only, on a random port. Every request needs the bearer token from
  `~/.pure-browser/daemon-<session>.json` (written with mode 0600). Requests carrying an `Origin` header (any web page)
  or a `Host` other than the loopback address are refused before the token is checked, which blocks cross-site
  requests and DNS rebinding.
- **Pairing.** `pure-browser extension` writes a copy of the extension to `~/.pure-browser/extension` with a random
  token in `pairing.json` (written with mode 0600), and Chrome loads that copy. Any program on the machine can listen
  on the extension's ports or connect to them, so both ends prove that they hold the token (HMAC over two nonces and
  the port) before anything else is said. The token itself is never sent. A copy of the extension without a token
  connects to nobody.
- **Extension host.** Listens on one of `127.0.0.1:47290-47297` and accepts a WebSocket only when its `Origin` is
  `chrome-extension://<pure-browser id>`, which web pages cannot set, and the proof holds.
- **Extension.** Refuses to attach to, detach from or close any tab but those it opened for the host (shown in a tab
  group) and the tabs that the page of an attached tab opens. For the latter it relies on that page's own DevTools
  events and takes the tab that Chrome creates right after: one per request, within a second. Pressing Cancel on Chrome's
  debugging bar takes a tab back for good. When the host disconnects the extension detaches from every tab; the tabs
  stay open.
- **Passwords.** `fill` reads values back masked for password-like fields; reports never contain the typed secret.

- **Files, addresses and scripts.** `upload` reads and `screenshot --out` writes only inside the working folder, links
  followed; `open` takes only `http`, `https` and `about` addresses; `eval` is off. The user lifts a limit in the
  environment of the CLI or the MCP server (`PURE_BROWSER_DIR`, `PURE_BROWSER_ALLOW`). No command and no page can.
- **Routines.** A file in `~/.pure-browser/routines` gives no permission: addresses, files and steps that may be
  impossible to undo are checked again at every run. What an agent did is kept in the daemon's memory to save it
  later, the texts it typed included, but not those of password, code and card fields.
- **Teaching.** `pure-browser teach` needs a terminal. It hears what you do in one tab, on one website, until you end
  it there or it is killed. The page can neither see that nor make steps up. The text of a password, code or card
  field is not read, as far as the field says that it is one.
- **Page text.** What a page wrote (snapshots, text, response bodies, script results, page changes) is given to the model
  between marks that carry a random id, so the page cannot write the end mark; titles, dialog messages and element names
  are quoted. The MCP instructions and `pure-browser help` say that such text is data, not instructions.

## What pure-browser does not protect against

- An agent with a shell of its own can set those variables, or read and send files without pure-browser. For such an
  agent the limits stop mistakes, not intent. They bind an agent that reaches pure-browser only through MCP.
- A model can still follow instructions it reads on a page. The marks make the origin plain; they do not enforce it.
- An agent you run can do in the browser anything you could do in those tabs, including submitting forms and
  spending money. Use `launch` mode (a separate profile) when the agent should not have your logins.
- Any process running as your user can read the daemon token and the pairing token. That is the same trust boundary as
  your browser profile on disk.
- The extension limits the host to its tabs, not to a set of DevTools commands: it forwards any command for those tabs.
- If another page opens a tab in the same instant as an agent's page, the extension can take the one for the other.

## Reporting

Report vulnerabilities privately to the maintainers through GitHub security advisories on this repository.
Do not open a public issue.
