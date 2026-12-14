// A fence around the agent. Agents run as the user with a shell, and a confused one goes looking for the fixture's
// source: in our runs one searched the home folder and sent what it found to its model provider. This is no sandbox;
// it watches the commands the agent starts and stops the episode at the first one that reaches outside the run's
// folders or inspects other processes. A sandbox is still the real answer.
import { execFile } from "node:child_process";
import { homedir } from "node:os";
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
  [/\$HOME\b|\$\{HOME\}|(^|[\s"'=])~(?:[\\/]|$|\s)|USERPROFILE|\$env:(?!WEBHAND_)\w+|%\w+%/i, "the home folder or the environment"],
  [/\b(?:netstat|wmic|tasklist|lsof|Get-CimInstance|Get-WmiObject|Get-Process|gwmi|gcim)\b|(^|[\s;|&(])(?:ps|ss)\s+-/i, "other processes"],
];

/** Paths that a command may name: the run's own folders and the programs it starts. Windows system paths too. */
const ALWAYS = [/[A-Za-z]:[\\/]+(?:Program Files(?: \(x86\))?|Windows)[\\/][^\s"']*/gi, /\/dev\/null\b/g, /\/usr\/bin\/[\w.-]+/g];

/**
 * Returns why a command line reaches outside the run, or undefined. `allowed` are the folders and files a command
 * may name (the run's temporary root, webhand's entry, the agent's entry); anything else absolute is outside, as
 * are paths that climb above the run, the home folder, and process listings.
 */
export function outsideReason(command: string, allowed: string[]): string | undefined {
  let rest = command;
  for (const path of allowed) rest = rest.replace(spellings(path), " ");
  for (const pattern of ALWAYS) rest = rest.replace(pattern, " ");
  for (const [pattern, reason] of ESCAPES) if (pattern.test(rest)) return reason;
  if (rest.toLowerCase().includes(homedir().toLowerCase().replace(/\\/g, "/")) || rest.toLowerCase().includes(homedir().toLowerCase()))
    return "the home folder or the environment";
  return undefined;
}

interface ProcessRow {
  pid: number;
  ppid: number;
  name: string;
  command: string;
}

async function processes(): Promise<ProcessRow[]> {
  if (process.platform === "win32") {
    const { stdout } = await run(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress",
      ],
      { maxBuffer: 64 << 20, windowsHide: true },
    );
    const rows = JSON.parse(stdout) as { ProcessId: number; ParentProcessId: number; Name: string; CommandLine: string | null }[];
    return rows.map((row) => ({ pid: row.ProcessId, ppid: row.ParentProcessId, name: row.Name, command: row.CommandLine ?? "" }));
  }
  const { stdout } = await run("ps", ["-A", "-o", "pid=,ppid=,comm=,args="], { maxBuffer: 64 << 20 });
  return stdout
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => ({ pid: Number(match[1]), ppid: Number(match[2]), name: match[3] ?? "", command: match[4] ?? "" }));
}

/** Programs the fence does not judge: the browser and the console host, started by webhand, not by the agent. */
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
      const rows = await processes();
      const children = new Map<number, ProcessRow[]>();
      for (const row of rows) children.set(row.ppid, [...(children.get(row.ppid) ?? []), row]);
      const stack = [...(children.get(root) ?? [])];
      while (stack.length && !stopped) {
        const row = stack.pop() as ProcessRow;
        stack.push(...(children.get(row.pid) ?? []));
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
