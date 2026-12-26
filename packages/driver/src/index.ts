// @webhand/driver: drive Chrome through the DevTools protocol with an honest outcome for every action.
export { type ActOptions, type ActionSteps, type Verified, act } from "./act.js";
export * as actions from "./actions.js";
export type { ClickArgs, FillResult, TargetArgs, UploadResult } from "./actions.js";
export { Browser } from "./browser.js";
export { type BrowserTarget, type Connection, connect, parseBrowserTarget } from "./connect.js";
export { WebhandError, cancelled, type WebhandErrorOptions, toErrorInfo } from "./errors.js";
export { type KeyChord, MODIFIERS, clickEvents, keyEvents, parseChord } from "./input.js";
export { type LaunchOptions, type LaunchedChrome, findChrome, launchChrome } from "./launch.js";
export { NetworkLog, type NetworkEntry, isWrite, toRequestEffect } from "./network.js";
export * as observe from "./observe.js";
export type { NetworkListItem, ScreenshotResult, SnapshotArgs, SnapshotResult, WaitArgs } from "./observe.js";
export { type DialogState, type ElementHandle, Page } from "./page.js";
export { RefCounter, type RefTarget, RefTable } from "./refs.js";
export { type AXNode, type RenderOptions, diffLines, renderAXTree } from "./snapshot.js";
export { CdpTransport, connectCdp } from "./transport/cdp.js";
export { EXTENSION_ID, type ExtensionListener, ExtensionTransport, type ListenOptions, listenForExtension } from "./transport/extension.js";
export { CALL_MS, type CdpEvent, type OpenedTarget, type PageTarget, type Transport, TransportError } from "./transport/transport.js";
