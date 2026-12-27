// The lesson at the terminal: says plainly that it records, prints each step as it is seen, and ends when the user presses
// a key in this terminal.
import { setTimeout as delay } from "node:timers/promises";
import type { Browser } from "@pure-browser/driver";
import { routineReport } from "./report.js";
import { notRoutine } from "./routine.js";
import type { Routines } from "./store.js";
import { type Shown, Teacher } from "./teacher.js";

/** What a lesson needs of the terminal. */
export interface LessonContext {
  print(text: string): void;
  /** Settles when the user ends the lesson: true to save it, false to throw it away. */
  ended(): Promise<boolean>;
}

const PAUSE_MS = 250;
/** A text is told when the typing rests, so the last one needs a moment. */
const LAST_MS = 1000;

/** Runs one lesson and saves it under the name. Gives false when the user threw it away. `url` is an address in full. */
export async function lesson(routines: Routines, browser: Browser, name: string, url: string, context: LessonContext): Promise<boolean> {
  const { print } = context;
  const known = await routines.files.read(name); // Also refuses a name that cannot be one, before anything is shown.
  const teacher = await Teacher.start(browser, url);
  print(`RECORDING what you do on ${teacher.origin}, in the tab with the red frame
Only this website is recorded, and no other tab. What you type is not saved: each text becomes a parameter, called like its
field. Passwords, codes and card numbers are not read at all.
Go slowly, and wait for the line of each step.
Press Enter here to save it as ${JSON.stringify(name)}${known ? ", as a new version of the routine that exists" : ""}, or Esc to throw it away.
`);
  let save: boolean | undefined;
  const ended = context.ended().then((answer) => {
    save = answer;
  });
  const show = (shown: Shown[]) => {
    for (const { kind, text } of shown) print(kind === "step" ? text : `   ! ${text}`);
  };
  while (save === undefined) {
    show(await teacher.poll());
    await Promise.race([ended, delay(PAUSE_MS)]);
  }
  if (save) {
    await delay(LAST_MS);
    show(await teacher.poll());
  }
  const plan = save ? await teacher.plan() : undefined;
  print("Recording has ended.");
  if (!plan) {
    print("Nothing was saved.");
    return false;
  }
  if (plan.steps.length < 2) throw notRoutine("No step was seen after the page was opened, so nothing was saved.");
  print(`Saved.\n${routineReport(await routines.keep(name, plan, "shown by the user"))}`);
  return true;
}
