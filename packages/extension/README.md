# Webhand extension

A thin Manifest V3 relay that lets the webhand host drive tabs **it opened** in your own Chrome: it opens them in
a "webhand" tab group, attaches `chrome.debugger` to them and to popups they open, forwards DevTools commands and
events, and detaches from everything when the host goes away. No browser logic lives here.

Install: build the repository (`npm run build`), open `chrome://extensions`, enable Developer mode, choose
"Load unpacked" and select this folder (`webhand extension` prints its path). Then run webhand with
`--browser extension`.
