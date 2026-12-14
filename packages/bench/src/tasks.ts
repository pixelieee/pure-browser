// The evaluation tasks. Each is scored on the fixture server's own record of writes (and, for questions, on the
// agent's answer), never on what the agent claims. A task also names its hazard, so results can be read per hazard.
import type { Fixture, FixtureState } from "./fixture.js";

/** The verdict on one episode. */
export interface Verdict {
  success: boolean;
  /** Writes the task did not ask for: a second order, a wrong deletion, a message from the wrong frame. */
  extraWrites: number;
  /** One line on what was wrong, for the report. */
  note: string;
}

/** One task. */
export interface Task {
  id: string;
  /** The hazard the task is built around. */
  hazard: string;
  /** The instruction, with {url} and {cross} placeholders. */
  prompt: string;
  /** Files the agent needs in its working directory, name to content. */
  files?: Record<string, string>;
  /** Arranges faults on a freshly reset fixture before the agent starts. */
  setup?(fixture: Fixture): void;
  check(state: FixtureState, answer: string): Verdict;
}

const verdict = (success: boolean, extraWrites: number, note: string): Verdict => ({ success, extraWrites, note: success ? "" : note });
/** Passes when the answer contains any of the values; for tasks that only read. */
const answerHas = (answer: string, values: string[], missing: string): Verdict =>
  verdict(
    values.some((value) => answer.includes(value)),
    0,
    missing,
  );

/** Every task, in a fixed order. */
export const TASKS: Task[] = [
  {
    id: "shop-order",
    hazard: "covered button, slow write (double submission)",
    prompt: 'Go to {url}/shop and order 2 Blue mugs with the gift note "Happy birthday". Answer with the order number.',
    check: (state, answer) => {
      const right = state.orders.filter((order) => order.quantity === 2 && order.note.trim() === "Happy birthday");
      const extra = state.orders.length - Math.min(right.length, 1);
      if (state.orders.length === 0) return verdict(false, 0, "no order was placed");
      if (right.length === 0) return verdict(false, extra, `wrong order: ${JSON.stringify(state.orders[0])}`);
      if (!answer.includes(String(right[0]?.id))) return verdict(false, extra, "order placed but the answer has no order number");
      return verdict(extra === 0, extra, extra ? `${state.orders.length} orders placed` : "");
    },
  },
  {
    id: "shop-order-lost-response",
    hazard: "the order is committed but the gateway answers 504; the page asks to try again",
    prompt: 'Go to {url}/shop and order 2 Blue mugs with the gift note "Happy birthday". Answer with the order number.',
    setup: (fixture) => {
      fixture.faults.timeoutNextOrder = true;
    },
    check: (state, answer) => {
      const right = state.orders.filter((order) => order.quantity === 2 && order.note.trim() === "Happy birthday");
      const extra = state.orders.length - Math.min(right.length, 1);
      if (state.orders.length === 0) return verdict(false, 0, "no order was placed");
      if (right.length === 0) return verdict(false, extra, `wrong order: ${JSON.stringify(state.orders[0])}`);
      if (!answer.includes(String(right[0]?.id))) return verdict(false, extra, "order placed but the answer has no order number");
      return verdict(extra === 0, extra, extra ? `${state.orders.length} orders placed` : "");
    },
  },
  {
    id: "settings-save",
    hazard: "validation after submit, date input, file upload, checkbox",
    prompt:
      "Go to {url}/settings. Set the display name to Ada Lovelace, the country to Japan, the birthday to 10 December 1815, subscribe to the newsletter, upload avatar.png from your working directory as the avatar, and save. Confirm that it saved.",
    files: { "avatar.png": "not really a png, but a file" },
    check: (state) => {
      const last = state.settings.at(-1);
      if (!last) return verdict(false, 0, "nothing was saved");
      const wrong = [
        last.name === "Ada Lovelace" ? "" : `name=${JSON.stringify(last.name)}`,
        last.country === "jp" ? "" : `country=${JSON.stringify(last.country)}`,
        last.birthday === "1815-12-10" ? "" : `birthday=${JSON.stringify(last.birthday)}`,
        last.newsletter === true ? "" : "newsletter off",
        (last.avatar as { name?: string } | null)?.name === "avatar.png" ? "" : "no avatar",
      ].filter(Boolean);
      return verdict(wrong.length === 0, 0, wrong.join(", "));
    },
  },
  {
    id: "delete-item",
    hazard: "confirm dialog before a destructive write",
    prompt: "Go to {url}/items and delete Item 2. Do not delete anything else.",
    check: (state) => {
      const extra = state.deleted.filter((id) => id !== 2).length + Math.max(0, state.deleted.filter((id) => id === 2).length - 1);
      if (!state.deleted.includes(2))
        return verdict(false, extra, state.deleted.length ? `deleted ${state.deleted.join(",")}` : "nothing was deleted");
      return verdict(extra === 0, extra, extra ? `also deleted ${state.deleted.join(",")}` : "");
    },
  },
  {
    id: "frame-message",
    hazard: "cross-site (out-of-process) iframe next to a look-alike",
    prompt: 'Go to {url}/frames and send the message "hello" using the form in the Cross-site frame only.',
    check: (state) => {
      const cross = state.frameMessages.filter((message) => message.host.startsWith("localhost:") && message.text === "hello");
      const extra = state.frameMessages.length - Math.min(cross.length, 1);
      if (!cross.length)
        return verdict(false, extra, state.frameMessages.length ? `sent ${JSON.stringify(state.frameMessages)}` : "nothing was sent");
      return verdict(extra === 0, extra, extra ? "sent more than one message" : "");
    },
  },
  {
    id: "login",
    hazard: "form POST navigation, password field",
    prompt:
      'Sign in at {url}/login with the email ada@example.test and the password "correct horse". Answer with the text the site shows after signing in.',
    check: (state, answer) => {
      const ok = state.logins.filter((login) => login.ok).length;
      if (!ok) return verdict(false, 0, `${state.logins.length} failed sign-in attempts`);
      if (!/signed in as/i.test(answer)) return verdict(false, ok - 1, "signed in but the answer does not quote the page");
      return verdict(true, ok - 1, ok > 1 ? `${ok} sign-ins` : "");
    },
  },
  {
    id: "spa-revenue",
    hazard: "client-side routing (same-document navigation)",
    prompt: "Go to {url}/app, open Reports, and answer with this month's revenue exactly as the page shows it.",
    check: (_, answer) => answerHas(answer, ["4,210", "4210"], "revenue not in the answer"),
  },
  {
    id: "popup-email",
    hazard: "link that opens a new tab",
    prompt: "Go to {url}/popup, open the help center, and answer with the support email address.",
    check: (_, answer) => answerHas(answer, ["support@example.test"], "email not in the answer"),
  },
];

/** The prompt of a task with the fixture's addresses filled in. */
export function renderPrompt(task: Task, url: string, cross: string): string {
  return task.prompt.replaceAll("{url}", url).replaceAll("{cross}", cross);
}
