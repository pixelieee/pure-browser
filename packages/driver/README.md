# @pure-browser/driver

Drives Chrome over the DevTools protocol. Pages with document epochs, out-of-process frames, a per-page network
log, accessibility snapshots with stable refs, and actions that report an honest outcome with observed effects.

```js
import { actions, connect, observe } from "@pure-browser/driver";

const { browser, close } = await connect({ kind: "launch" });
const page = await browser.newPage();
await actions.navigate(page, "https://example.com");
console.log(observe.formatSnapshot(await observe.snapshot(page)));
const report = await actions.click(page, { target: "e1" });
console.log(report.effects); // navigation, writes with status, opened pages, dialog
await close();
```

Transports: `CdpTransport` (a launched Chrome or any DevTools endpoint) and `ExtensionTransport` (the user's
Chrome through the pure-browser extension). See [ARCHITECTURE.md](../../ARCHITECTURE.md).
