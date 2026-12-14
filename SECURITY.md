# Security

webhand drives a browser on behalf of an agent. In `extension` mode that browser is the user's own, with their
logins, so the boundaries below matter.

## Boundaries

- **Daemon.** Listens on `127.0.0.1` only, on a random port. Every request needs the bearer token from
  `~/.webhand/daemon-<session>.json` (written with mode 0600). Requests carrying an `Origin` header (any web page)
  or a `Host` other than the loopback address are refused before the token is checked, which blocks cross-site
  requests and DNS rebinding.
- **Extension host.** Listens on `127.0.0.1:47290-47297` and accepts a WebSocket only when its `Origin` is
  `chrome-extension://<webhand id>`. Web pages cannot set that origin.
- **Extension.** Attaches `chrome.debugger` only to tabs the host opened (shown in a tab group) and to popups
  those tabs open. It never attaches to the user's other tabs. When the host disconnects it detaches from every
  tab. Chrome shows its "being debugged" bar on attached tabs.
- **Passwords.** `fill` reads values back masked for password-like fields; reports never contain the typed secret.

## What webhand does not protect against

- An agent you run can do in the browser anything you could do in those tabs, including submitting forms and
  spending money. Use `launch` mode (a separate profile) when the agent should not have your logins.
- Any process running as your user can read the daemon token. That is the same trust boundary as your browser
  profile on disk.

## Reporting

Report vulnerabilities privately to the maintainers through GitHub security advisories on this repository.
Do not open a public issue.
