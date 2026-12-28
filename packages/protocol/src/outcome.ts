// The outcome model: what a failed command did to the page and the app behind it. This is pure-browser's central
// contract. Every error carries an outcome and a retry safety, so a caller can decide whether repeating the
// command could duplicate a side effect (submit an order twice, post a comment twice).

/**
 * What a command changed.
 * - `not_applied`: nothing reached the page. The page and the app are as they were.
 * - `applied`: the command took effect, then something after it failed (for example, waiting for the page to settle).
 * - `unknown`: the command may or may not have taken effect (input dispatched and the connection dropped, page script
 *   threw midway). Look at the page, or at the action's observed effects, before repeating it.
 */
export type Outcome = "not_applied" | "applied" | "unknown";

/**
 * Whether sending the same command again is safe with respect to side effects.
 * - `safe`: repeating cannot cause a duplicate side effect (it did not happen, or it is idempotent).
 * - `verify_first`: check the page state first; repeating blindly may duplicate a write.
 * - `forbidden`: do not repeat this command as is (the input is wrong, or the effect already happened).
 */
export type RetrySafety = "safe" | "verify_first" | "forbidden";

/** What a caller should do next, as a machine-readable hint. */
export type Recovery = "fix_input" | "open_page" | "connect" | "snapshot" | "inspect" | "handle_dialog" | "wait" | "none";
