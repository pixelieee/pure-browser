# Pure Browser extension

A thin Manifest V3 relay that lets the pure-browser host drive tabs **it opened** in your own Chrome: it opens them in
a "pure-browser" tab group, attaches `chrome.debugger` to them and to popups they open, forwards DevTools commands and
events, and detaches from everything when the host goes away. No browser logic lives here.

Install: build the repository (`npm run build`), run `pure-browser extension`, open `chrome://extensions`, enable
Developer mode, choose "Load unpacked" and select the folder the command printed. Then run pure-browser with
`--browser extension`.

The command copies this folder and adds `pairing.json` with a random token. The extension talks only to a host that holds
the same token, so this folder itself, without the file, connects to nobody. Run the command again after an update and
press Reload in `chrome://extensions`; the token stays.
