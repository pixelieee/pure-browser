# Changelog

## 0.1.0 (unreleased)

- First version. See the repository README.
- The extension talks only to a host that proves it holds the pairing token. It used to accept the first program that
  answered on one of its ports. Install it again with `pure-browser extension`; an older copy is refused.
- It refuses to attach to, detach from or close a tab it was not given.
- Tabs that an agent's page opens are found by the page's own request, not by `openerTabId`. Popups of a tab in the
  background used to be missed, and a tab that the user opened beside an agent's tab was handed over.
- Renamed from Webhand to Pure Browser. The key in the manifest is the same, so Chrome gives it the same id and the new
  folder takes the place of the old one. The wire protocol is 3: an older copy is refused, so load the new folder once.
