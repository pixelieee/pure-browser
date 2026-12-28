# @pure-browser/routines

A routine is a task on a website that was done or shown once and is repeated with one call. This package has the records
of what was done, the routines made of them, their files, the runs, what is learned from those, and the teacher that
watches a user. It reads no arguments and prints nothing.

```js
import { Records, RoutineFiles, Routines, Teacher } from "@pure-browser/routines";

const routines = new Routines(new RoutineFiles(folder), new Records());
const teacher = await Teacher.start(browser, "https://crm.example.test/people/new"); // A tab of its own, in front.
for (const { kind, text } of await teacher.poll()) show(kind, text); // Again and again, until the user ends the lesson.
teacher.comment(2, "take the newest one"); // Every run leaves step 2 to its caller, and says this.
await routines.keep("add-person", await teacher.plan(), "shown by the user");

const admit = { url: (address) => address, file: async (path) => path }; // Or throw: a routine is no permission.
const { replay } = await routines.run("add-person", { values: { name: "Ada" }, from: 1, irreversible: [] }, { browser, admit });
console.log(replay.stop ?? "done");
```

The rules are in [docs/ROUTINES.md](../../docs/ROUTINES.md).
