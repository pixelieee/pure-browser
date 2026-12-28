// The lesson at the terminal: says plainly that it records, prints each step as it is seen, takes comments on them, and ends
// when the user presses a key in this terminal.
import { setTimeout as delay } from "node:timers/promises";
import { type Browser, toErrorInfo } from "@pure-browser/driver";
import { type Routines, Teacher, notRoutine } from "@pure-browser/routines";
import { routineReport } from "./report.js";

/** What a lesson needs of the terminal. */
export interface LessonContext {
  print(text: string): void;
  /** Settles when the user ends the lesson: true to save it, false to throw it away. Until then `hear` gets each comment. */
  ended(hear: (comment: string) => void): Promise<boolean>;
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
If a step is to be done in another way each time, say how: type it here after its line, such as "take the newest one", and
press Enter. Your agent then does that step. Do not write a password.
With nothing typed, press Enter here to save it as ${JSON.stringify(name)}${known ? ", as a new version of the routine that exists" : ""}, or Esc to throw it away.
`);
  let save: boolean | undefined;
  const comments: string[] = [];
  const ended = context
    .ended((comment) => comments.push(comment))
    .then((answer) => {
      save = answer;
    });
  /** Prints what is new. A comment belongs to the last step that was done before it. */
  const look = async () => {
    const heard = comments.splice(0);
    for (const { kind, text } of await teacher.poll()) print(kind === "step" ? text : `   ! ${text}`);
    for (const comment of heard) {
      try {
        teacher.comment(teacher.count, comment);
        print(`   comment on step ${teacher.count}: ${JSON.stringify(comment)}`);
      } catch (error) {
        print(`   ! ${toErrorInfo(error).message}`);
      }
    }
  };
  while (save === undefined) {
    await look();
    await Promise.race([ended, delay(PAUSE_MS)]);
  }
  if (save) {
    await delay(LAST_MS);
    await look();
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
