// The person at this terminal during a lesson. What they type is a comment, which Enter ends; with nothing typed Enter
// and Esc end the lesson.
import { type Interface, clearLine, createInterface, cursorTo } from "node:readline";
import type { ReadStream, WriteStream } from "node:tty";
import type { LessonContext } from "./lesson.js";

/** A terminal for one lesson. Call `close` at the end, whatever became of the lesson, to let go of the keyboard. */
export function terminal(input: ReadStream, output: WriteStream): LessonContext & { close(): void } {
  let line: Interface | undefined;
  return {
    print: (text) => {
      // What is being typed moves down, below the new line.
      const typing = line?.line;
      if (typing) {
        cursorTo(output, 0);
        clearLine(output, 0);
      }
      output.write(`${text}\n`);
      if (typing) line?.prompt(true);
    },
    ended: (hear) =>
      new Promise((resolve) => {
        const typed = createInterface({ input, output, terminal: true, prompt: "", historySize: 0 });
        line = typed;
        const end = (save: boolean) => {
          resolve(save);
          typed.close();
        };
        typed.on("line", (text) => (text.trim() ? hear(text.trim()) : end(true)));
        typed.on("SIGINT", () => end(false)).on("close", () => resolve(false));
        input.on("keypress", (_, key: { name?: string }) => {
          if (key.name !== "escape") return;
          if (!typed.line) return end(false);
          typed.write(null, { ctrl: true, name: "e" });
          typed.write(null, { ctrl: true, name: "u" });
        });
      }),
    close: () => line?.close(),
  };
}
