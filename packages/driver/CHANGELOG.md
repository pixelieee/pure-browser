# Changelog

## 0.1.0 (unreleased)

- First version. See the repository README.
- A write that the server answers with a redirect (the usual form post: POST, 303, GET) is reported as a write. It used to
  vanish from the report, because the browser reuses the request id for the page the redirect leads to.
- A ref number is never used twice in a session. Numbers used to start again at `e1` on every document and page, so an
  old ref could name another element after a new snapshot; it is now refused with `STALE_REF`.
