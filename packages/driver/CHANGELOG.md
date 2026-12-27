# Changelog

## 0.1.0 (unreleased)

- First version. See the repository README.
- A write that the server answers with a redirect (the usual form post: POST, 303, GET) is reported as a write. It used to
  vanish from the report, because the browser reuses the request id for the page the redirect leads to.
- A ref number is never used twice in a session. Numbers used to start again at `e1` on every document and page, so an
  old ref could name another element after a new snapshot; it is now refused with `STALE_REF`.
- `type` and `press` refuse a target that does not take the focus, and `type` refuses when the focus is not on a text
  field. They used to report success while the keys went elsewhere.
- `fill`, `check` and `uncheck` read the field back once the page has settled, and the report carries a `warning` when it
  does not hold what was asked for. A masked field is compared in the page, not by length.
- Every call to the browser has a time limit, 15 s unless the call says otherwise (25 s for a navigation or a script). A
  page whose script never ends used to hang the caller for ever. A call that ran out of time is `TIMEOUT`: `not_applied`
  before the first input, `unknown` after it. No call is sent again.
- `Page.exclusive` takes an `AbortSignal`. A command cancelled before its first input ends with `CANCELLED`.
- `listenForExtension` takes the pairing `token` and accepts only an extension that proves it holds it.
- An action waits for a popup that its page asked for. On a slow machine the report could miss it.
- A click in a cross-site frame reaches it when the tab is not in front. It used to go to the outer page, and the
  report said `ok`. A tab of pure-browser now counts as visible and focused for its page; where Chrome does not allow
  that, such a click is refused.
- A click no longer waits for the page to draw a frame before it presses. In a tab that is not in front that took up to a
  second.
- `elements` reads what can be acted on in all frames of a page, describes an element by what it is and what is around it,
  and finds it again in another document: exactly one, or none.
- `watch` tells what a user does by hand in a page, each thing with a description of its element. No key or click is lost
  because a large page takes long to read.
- A snapshot with `diff` compares the whole page. It compared the first 500 lines, so a change further down was reported
  as no change. `maxLines` limits only what is returned, the changes included.
- `connect` and the CLI's `Session` take a transport from outside: `{ kind: "transport", open, describe }`.
- `Browser.adoptPage` takes a tab that exists already. Such a tab is lent: `closePage` and `close` let go of it and leave
  it open, and the same goes for its popups. `closePage` says whether it closed the tab.
- Breaking: `Transport` has `releasePage`, and no `kind`, which nothing used.
