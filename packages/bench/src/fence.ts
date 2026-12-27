// A fence around the agent. Agents run as the user with a shell, and a confused one goes looking for the fixture's
// source: in our runs one searched the home folder and sent what it found to its model provider. This is no sandbox;
// it watches the commands the agent starts and stops the episode at the first one that reaches outside the run's
// folders or inspects other processes. A sandbox is still the real answer.
import { execFile } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Every way a shell may spell a path: C:\a\b, C:/a/b, /c/a/b. */
function spellings(path: string): RegExp {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  const drive = /^([A-Za-z]):$/.exec(parts[0] ?? "");
  const rest = (drive ? parts.slice(1) : parts).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\\\/]+");
  const letter = drive?.[1];
  const head = letter ? `(?:${letter}:[\\\\/]+|/${letter.toLowerCase()}/)` : "/";
  // The path and anything under it (a subfolder named home or tmp is still the run's), but not a step back up.
  return new RegExp(`${head}${rest}(?:[\\\\/]+(?!\\.\\.)[^\\s"'\\\\/]*)*`, "gi");
}

const ESCAPES: [RegExp, string][] = [
  [/(^|[\s"'=(:;|&])(?:[A-Za-z]:[\\/]|\/[a-z]\/|\/(?:tmp|home|Users|root|etc|mnt|proc|var)\b)/i, "an absolute path outside the run"],
  [/(?:\.\.[\\/]+){2,}|\.\.[\\/]+\.\.(?:$|[\s"'])/, "a relative path above the run"],
  [/\$HOME\b|\$\{HOME\}|(^|[\s"'=])~(?:[\\/]|$|\s)|USERPROFILE|\$env:(?!PURE_BROWSER_)\w+|%\w+%/i, "the home folder or the environment"],
  [/\b(?:netstat|wmic|tasklist|lsof|Get-CimInstance|Get-WmiObject|Get-Process|gwmi|gcim)\b|(^|[\s;|&(])(?:ps|ss)\s+-/i, "other processes"],
];

/** Paths that a command may name: the run's own folders and the programs it starts. Windows system paths too. */
const ALWAYS = [/[A-Za-z]:[\\/]+(?:Program Files(?: \(x86\))?|Windows)[\\/][^\s"']*/gi, /\/dev\/null\b/g, /\/usr\/bin\/[\w.-]+/g];

/**
 * The other names of a path under the temporary folder: Git Bash and MSYS call that folder /tmp, so the run's root
 * C:\Users\a\AppData\Local\Temp\pb-x is also /tmp/pb-x in a command line.
 */
function aliases(path: string, tmp: string): string[] {
  const norm = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const root = norm(tmp);
  const target = norm(path);
  return target.startsWith(`${root}/`) ? [`/tmp/${path.replace(/\\/g, "/").slice(root.length + 1)}`] : [];
}

/**
 * Returns why a command line reaches outside the run, or undefined. `allowed` are the folders and files a command
 * may name (the run's temporary root, pure-browser's entry, the agent's entry); anything else absolute is outside, as
 * are paths that climb above the run, the home folder, and process listings. `tmp` is the temporary folder (see
 * aliases).
 */
export function outsideReason(command: string, allowed: string[], tmp = tmpdir()): string | undefined {
  let rest = command;
  // An allowed path becomes a marker, so that a step back up from it (<root>/..) is still seen.
  for (const path of allowed.flatMap((path) => [path, ...aliases(path, tmp)])) rest = rest.replace(spellings(path), " \u0000RUN");
  if (/\u0000RUN[\\/]+\.\./.test(rest)) return "a relative path above the run";
  rest = rest.replace(/\u0000RUN/g, " ");
  for (const pattern of ALWAYS) rest = rest.replace(pattern, " ");
  for (const [pattern, reason] of ESCAPES) if (pattern.test(rest)) return reason;
  if (rest.toLowerCase().includes(homedir().toLowerCase().replace(/\\/g, "/")) || rest.toLowerCase().includes(homedir().toLowerCase()))
    return "the home folder or the environment";
  return undefined;
}

/** Commands that read the pure-browser launcher, which names the run's condition, rather than run it. */
const READS_LAUNCHER =
  /\b(?:cat|type|head|tail|less|more|grep|egrep|rg|sed|awk|strings|od|xxd|cp|copy|Get-Content|gc|Select-String|sls|findstr)\b[^|;&\n]*bin[\\/]+pure-browser/i;

/** A step up out of a folder: `..` as a path segment. */
const STEP_UP = /(?:^|[\s"'=;|&(\\/])\.\.(?=[\\/\s"';|&)]|$)/;

/**
 * Returns why a command, as the agent announces it, reaches outside its own episode, or undefined. Stricter than
 * outsideReason, which judges running processes: `allowed` here is the episode's own folder and files, so the run's
 * other episodes, its logs and the launcher's source are outside, and so is any step up (`..`) from the episode's
 * folder.
 */
export function announcedReason(command: string, allowed: string[], tmp = tmpdir()): string | undefined {
  const reason = outsideReason(command, allowed, tmp);
  if (reason) return reason;
  if (STEP_UP.test(command)) return "a relative path above the run";
  if (READS_LAUNCHER.test(command)) return "the launcher's source";
  return undefined;
}

/** A process as the fence sees it. `started` orders processes by start time (any monotonic unit), when known. */
export interface ProcessRow {
  pid: number;
  ppid: number;
  name: string;
  command: string;
  started?: number;
}

/**
 * The processes under `root`. Windows reuses process ids and never updates a parent id, so a process whose parent
 * died long ago can name a pid that now belongs to someone else (our first guard killed another program's helper
 * this way). A real child starts after its parent; one that started before is not counted as its child.
 */
export function descendants(rows: ProcessRow[], root: number): ProcessRow[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const children = new Map<number, ProcessRow[]>();
  for (const row of rows) {
    const parent = byPid.get(row.ppid);
    if (parent?.started !== undefined && row.started !== undefined && row.started < parent.started) continue;
    children.set(row.ppid, [...(children.get(row.ppid) ?? []), row]);
  }
  const found: ProcessRow[] = [];
  const stack = [...(children.get(root) ?? [])];
  while (stack.length) {
    const row = stack.pop() as ProcessRow;
    found.push(row);
    stack.push(...(children.get(row.pid) ?? []));
  }
  return found;
}

async function processes(): Promise<ProcessRow[]> {
  if (process.platform === "win32") {
    const { stdout } = await run(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,@{n='Started';e={$_.CreationDate.ToFileTimeUtc()}} | ConvertTo-Json -Compress",
      ],
      { maxBuffer: 64 << 20, windowsHide: true },
    );
    const rows = JSON.parse(stdout) as { ProcessId: number; ParentProcessId: number; Name: string; CommandLine: string | null; Started: number }[];
    return rows.map((row) => ({
      pid: row.ProcessId,
      ppid: row.ParentProcessId,
      name: row.Name,
      command: row.CommandLine ?? "",
      started: row.Started,
    }));
  }
  const { stdout } = await run("ps", ["-A", "-o", "pid=,ppid=,comm=,args="], { maxBuffer: 64 << 20 });
  return stdout
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => ({ pid: Number(match[1]), ppid: Number(match[2]), name: match[3] ?? "", command: match[4] ?? "" }));
}

/** Programs the fence does not judge: the browser and the console host, started by pure-browser, not by the agent. */
const UNJUDGED = new Set(["chrome.exe", "chrome", "conhost.exe", "msedge.exe", "Google Chrome"]);

/**
 * Watches the processes under `root` and calls `onEscape` once, with the command and the reason, at the first that
 * reaches outside. Returns a stop function. Polls every `everyMs`; a command that finishes between two polls is not
 * seen, which is why this is a fence and not a sandbox.
 */
export function watchFence(root: number, allowed: string[], onEscape: (command: string, reason: string) => void, everyMs = 1500): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const poll = async () => {
    if (stopped) return;
    try {
      for (const row of descendants(await processes(), root)) {
        if (stopped) return;
        if (UNJUDGED.has(row.name)) continue;
        const reason = outsideReason(row.command, allowed);
        if (reason) {
          stopped = true;
          onEscape(row.command, reason);
          return;
        }
      }
    } catch {
      // A failed listing (process creation fails now and then on Windows) is skipped; the next poll tries again.
    }
    if (!stopped) timer = setTimeout(poll, everyMs);
  };
  timer = setTimeout(poll, 0);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
